"""Same-origin, seat-authorized Socket.IO transport for independent rooms."""
from base64 import b64encode
import gzip
import os
import secrets
import time
from functools import cache, wraps
from pathlib import Path
from flask import Flask, make_response, render_template, redirect, url_for, session, request
from flask_socketio import SocketIO, emit, join_room, leave_room
from web.rooms import RoomRegistry
from web.replays import ReplayStore
from web.house_manager import BOT_TYPES, RETIRED_BOT_TYPES, RETIRED_BOT_MESSAGE

app = Flask(__name__)
app.config.update(SECRET_KEY=os.environ.get('CAMBIO_SECRET_KEY') or secrets.token_hex(32),
                  SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE='Lax',
                  SESSION_COOKIE_SECURE=os.environ.get('CAMBIO_SECURE_COOKIE') == '1',
                  MAX_CONTENT_LENGTH=16384)
socketio = SocketIO(app, async_mode='threading', max_http_buffer_size=16384)
registry = RoomRegistry(socketio, replay_store=ReplayStore.from_environment())


@cache
def _arcade_font_css():
    # Deliver both small faces in the first stylesheet. Even on a cold visit
    # the browser can paint the menu and its labels in the same frame.
    def face(family, weight, file):
        font = Path(app.static_folder, 'arcade', file).read_bytes()
        src = b64encode(font).decode('ascii')
        return (f'@font-face {{font-family:{family};font-weight:{weight};font-display:block;'
                f'src:url(data:font/woff2;base64,{src}) format("woff2");}}')

    return face('Jersey', 400, 'jersey-10.woff2') + face('Chakra', 500, 'chakra-petch.woff2')


@app.get('/arcade-fonts.css')
def arcade_fonts():
    return _arcade_font_css(), {'Content-Type': 'text/css; charset=utf-8'}


def _shared_artwork():
    if request.endpoint == 'arcade_fonts':
        return True
    if request.endpoint != 'static':
        return False
    file = Path(request.view_args['filename'])
    return file.parent == Path('arcade/deck') and file.suffix == '.webp'


@app.before_request
def browser_identity():
    if request.path == '/healthz' or _shared_artwork(): return
    if 'identity' not in session: session['identity'] = secrets.token_hex(32)


@app.after_request
def headers(response):
    response.headers['Referrer-Policy'] = 'same-origin'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    # Only the shared fonts and deck graphics can be reused between renders.
    response.headers['Cache-Control'] = (
        'private, max-age=86400' if response.status_code == 200 and _shared_artwork()
        else 'no-store'
    )
    return response


@app.context_processor
def optional_bot_status():
    return {'mobile_preview': reviewed_ui_enabled(), 'web_bot_default': web_bot_default()}


def reviewed_ui_enabled():
    return app.config.get('CAMBIO_REVIEWED_UI', False) or os.environ.get('CAMBIO_MOBILE_PREVIEW') == '1'


def web_bot_default():
    return BOT_TYPES[0]


@app.get('/')
def lobby():
    return render_template('lobby.html', room_code=None)


@app.get('/tutorial')
def tutorial():
    return render_template('tutorial.html')


def _build_table_page():
    # Only checked-in assets go into the shared document. Cookies, language
    # selection and game state stay outside the cached bytes.
    root = Path(app.static_folder)

    def asset(file):
        return (root / file).read_text(encoding='utf-8')

    def card(name):
        image = (root / 'arcade' / 'deck' / f'{name}.webp').read_bytes()
        return 'data:image/webp;base64,' + b64encode(image).decode('ascii')

    faces = {name: card(name) for name in
             ('hearts-k', 'clubs-9', 'clubs-3', 'hearts-7', 'diamonds-2', 'hearts-3')}
    page = render_template('embed.html', asset=asset, fonts=_arcade_font_css(),
                           faces=faces, back=card('back')).encode('utf-8')
    return page, gzip.compress(page, compresslevel=6, mtime=0)


_cached_table_page = cache(_build_table_page)


@app.get('/tutorial/round')
def tutorial_round():
    # The portfolio iframe and the standalone round use one document.
    # Local previews should pick up CSS and script edits without a restart.
    plain, compressed = _build_table_page() if app.jinja_env.auto_reload else _cached_table_page()
    use_gzip = request.accept_encodings['gzip'] > 0
    response = make_response(compressed if use_gzip else plain)
    if use_gzip:
        response.headers['Content-Encoding'] = 'gzip'
    response.vary.add('Accept-Encoding')
    return response


@app.get('/room/<code>')
def room_page(code):
    try: room = registry.get(code)
    except ValueError:
        return render_template('lobby.html', room_code=code.upper(), expired=True), 404
    with room.lock:
        seat = room.owners.get(session['identity'])
        playing = seat and room.manager.game_active
        issue = None if seat else room.join_issue()
    if playing:
        return render_template('game.html', player_id=seat, room_code=room.code)
    # A saved display name alone must never claim a new seat on an invite.
    return render_template('lobby.html', room_code=room.code, resume=bool(seat), join_issue=issue)


@app.get('/game/<player_id>')
def legacy_game(player_id):
    # Old public player IDs never grant access to a seat.
    return redirect(url_for('lobby'))


@app.get('/healthz')
def health():
    # Production sets this only after verifying and loading the checkpoint.
    digest = app.config.get('CAMBIO_STUDENT_SHA256')
    headers = {'X-Cambio-Student-SHA256': digest} if digest else {}
    return {'status': 'ok'}, 200, headers


@socketio.on('connect')
def connect(auth=None):
    limit = app.config.get('CAMBIO_MAX_CONNECTIONS', 0)
    if limit and len(socketio.server.eio.sockets) > limit: return False
    return bool(session.get('identity'))


def guarded(fn):
    @wraps(fn)
    def handler(data=None):
        try:
            if not registry.allow(request.sid): raise ValueError('Too many requests. Wait a moment and try again.')
            if data is None: data = {}
            if not isinstance(data, dict): raise ValueError('Invalid request.')
            with registry.lock:
                return fn(data)
        except ValueError as exc:
            emit('error', {'message': str(exc)})
        except (TypeError, KeyError):
            emit('error', {'message': 'Invalid request.'})
    return handler


def bound(data, host=False):
    binding = registry.bindings.get(request.sid)
    if not binding: raise ValueError('Join your room first.')
    code, identity, seat = binding
    if data.get('room_code') != code: raise ValueError('This action belongs to another room.')
    room = registry.get(code)
    if identity != session.get('identity') or room.owners.get(identity) != seat:
        raise ValueError('Your seat is no longer available.')
    if host and room.host != identity: raise ValueError('Only the host can do that.')
    return room, seat


def broadcast(room):
    for sid in tuple(room.connections):
        binding = registry.bindings.get(sid)
        if binding:
            socketio.emit('lobby_state', room.public(binding[1]), to=sid)
    # Presence is independent of private turn scheduling/revision.
    socketio.emit('presence', {'players': room.public(None)['players']}, to=room.code)
    room.publish_recovery()


def unbind():
    binding = registry.bindings.pop(request.sid, None)
    if binding:
        code, _, seat = binding
        room = registry.rooms.get(code)
        leave_room(code)
        leave_room(f'{code}:seat:{seat}')
        if room:
            with room.lock:
                room.connections.pop(request.sid, None)
                if seat not in room.connections.values(): room.manager.replay.connection(seat, False)
                if seat not in room.connections.values(): room.disconnected_since.setdefault(seat, time.monotonic())
                broadcast(room)


def bind(room):
    unbind()
    identity = session['identity']
    seat = room.owners[identity]
    registry.bindings[request.sid] = (room.code, identity, seat)
    room.connections[request.sid] = seat
    room.disconnected_since.pop(seat, None)
    room.manager.replay.connection(seat, True)
    join_room(room.code)
    join_room(f'{room.code}:seat:{seat}')
    emit('room_joined', room.public(identity))
    broadcast(room)
    if room.manager.game_active: room.manager.on_human_joined(seat)


@socketio.on('create_room')
@guarded
def create_room(data):
    identity = session['identity']
    # Prevent one socket from reserving unbounded rooms on accidental retries.
    if request.sid in registry.bindings: raise ValueError('You are already at a table.')
    room = registry.create(identity, data.get('name'))
    with room.lock: bind(room)


@socketio.on('join_room')
@guarded
def enter_room(data):
    room = registry.get(data.get('room_code'))
    # Unbind before acquiring another room's lock (no cross-room lock cycle).
    unbind()
    with room.lock:
        registry.claim(room, session['identity'], data.get('name'))
        bind(room)


@socketio.on('add_player')
@guarded
def add_bot(data):
    room, seat = bound(data, host=True)
    with room.lock:
        if room.manager.game_active: raise ValueError('Wait until the round ends.')
        if len(room.manager.lobby_players) >= 6: raise ValueError('This table is full (6 seats).')
        kind, name = data.get('type', web_bot_default()), data.get('name', '')
        if kind in RETIRED_BOT_TYPES:
            raise ValueError(RETIRED_BOT_MESSAGE)
        if kind == 'distilled_student':
            raise ValueError('The legacy v1.3 student is retired. Select OPD student for the current rules.')
        if kind not in app.config.get('CAMBIO_ALLOWED_BOT_TYPES', BOT_TYPES):
            raise ValueError('Choose a bot style available in this lobby. Friends join using the room link.')
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 20: raise ValueError('Use a bot name between 1 and 20 characters.')
        bot_id = secrets.token_hex(12)
        room.manager.add_lobby_player(bot_id, name.strip(), kind)
        room.bot_creators[bot_id] = seat
        registry.activity(room)
        broadcast(room)


@socketio.on('rename_player')
@guarded
def rename_player(data):
    room, seat = bound(data)
    with room.lock:
        if room.manager.game_active: raise ValueError('Return to the lobby to change names.')
        player = room.manager.lobby_players.get(data.get('player_id'))
        if not player: raise ValueError('That seat is no longer available.')
        if not room.can_rename(seat, player):
            raise ValueError('You can only rename yourself or a bot you added.')
        name = data.get('name')
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 20:
            raise ValueError('Use a name between 1 and 20 characters.')
        name = name.strip()
        if name == player['name']: return True
        room.manager.check_name_available(name)
        player['name'] = name
        registry.activity(room)
        broadcast(room)
        return True


@socketio.on('set_card_visibility')
@guarded
def set_card_visibility(data):
    room, _ = bound(data, host=True)
    with room.lock:
        changed=room.manager.set_card_visibility(data.get('keep_cards_visible'))
        if changed and room.manager.game_active and room.manager.game.phase != 'over':
            message=room.chat.announce_visibility(room.manager.next_keep_cards_visible)
            socketio.emit('chat_message',message,to=room.code)
        registry.activity(room)
        broadcast(room)


@socketio.on('remove_player')
@guarded
def remove_bot(data):
    room, _ = bound(data, host=True)
    with room.lock:
        if room.manager.game_active: raise ValueError('Wait until the round ends.')
        player = room.manager.lobby_players.get(data.get('player_id'))
        if not player: raise ValueError('That seat is no longer available.')
        if player['type'] == 'human':
            if player['id'] in room.connections.values(): raise ValueError('Connected friends must leave their own seat.')
            owner = next(owner for owner, seat in room.owners.items() if seat == player['id'])
            del room.owners[owner]
        room.disconnected_since.pop(player['id'], None)
        room.bot_creators.pop(player['id'], None)
        room.manager.remove_lobby_player(player['id'])
        registry.activity(room)
        broadcast(room)


@socketio.on('start_game')
@guarded
def start(data):
    room, _ = bound(data, host=True)
    with room.lock:
        if room.manager.game_active: raise ValueError('This round has already started.')
        if not set(room.owners.values()) <= set(room.connections.values()):
            raise ValueError('Wait for every friend to reconnect before starting.')
        room.manager.start_game()
        registry.activity(room)
        socketio.emit('game_started', {'url': f'/room/{room.code}'}, to=room.code)


@socketio.on('join_game')
@guarded
def join_game(data):
    enter_room.__wrapped__(data)


@socketio.on('decision')
@guarded
def decision(data):
    room, seat = bound(data)
    if data.get('player_id', seat) != seat: raise ValueError('You can only play your own seat.')
    choice = data.get('decision')
    if room.manager.submit_decision(seat, choice) and choice.get('kind') != 'draw':
        registry.activity(room)  # draw is automatic in the browser, not human activity


@socketio.on('opening_ready')
@guarded
def opening_ready(data):
    room, seat = bound(data)
    if data.get('player_id',seat) != seat: raise ValueError('You can only ready your own seat.')
    if room.manager.acknowledge_opening(seat,data.get('round_id')):
        registry.activity(room)


@socketio.on('replay_presented')
@guarded
def replay_presented(data):
    room, seat = bound(data)
    with room.lock:
        if data.get('round_id') == room.manager.round_id:
            room.manager.replay.ready(seat, data.get('revision'), data.get('peek_visible'), data.get('interactive'))


@socketio.on('play_again_same')
@guarded
def restart(data):
    room, _ = bound(data, host=True)
    with room.lock:
        m = room.manager
        if not m.game or m.game.phase != 'over' or data.get('round_id') != m.round_id:
            raise ValueError('The round must finish before starting another.')
        m.restart_same_players()
        registry.activity(room)
        for seat in set(room.connections.values()): m.on_human_joined(seat)
        socketio.emit('game_restarted', {'url': f'/room/{room.code}'}, to=room.code)


@socketio.on('play_again')
@guarded
def return_lobby(data):
    room, _ = bound(data, host=True)
    with room.lock:
        m = room.manager
        if not m.game or m.game.phase != 'over' or data.get('round_id') != m.round_id:
            raise ValueError('The round must finish before returning to the lobby.')
        players = m.lobby_players.copy()
        m.reset()
        m.lobby_players = players
        registry.activity(room)
        socketio.emit('return_to_lobby', {'url': f'/room/{room.code}'}, to=room.code)


@socketio.on('disconnect')
def disconnect(reason=None):
    with registry.lock:
        unbind()
        registry.rates.pop(request.sid, None)


@socketio.on('leave_table')
@guarded
def leave_table(data):
    room, seat = bound(data)
    with room.lock:
        if room.host == session['identity']:
            registry.close(room, 'host_ended')
            return
        if room.manager.game_active: raise ValueError('Your seat stays reserved until the round ends.')
        identity = session['identity']
        room.manager.remove_lobby_player(seat)
        del room.owners[identity]
        room.disconnected_since.pop(seat, None)
        for sid, connected_seat in list(room.connections.items()):
            if connected_seat != seat: continue
            socketio.emit('seat_left', {}, to=sid)
            leave_room(room.code, sid=sid)
            leave_room(f'{room.code}:seat:{seat}', sid=sid)
            room.connections.pop(sid, None)
            registry.bindings.pop(sid, None)
        registry.activity(room)
        broadcast(room)


@socketio.on('end_table')
@guarded
def end_table(data):
    room, _ = bound(data, host=True)
    registry.close(room, 'host_ended')


@socketio.on('get_recovery_state')
@guarded
def get_recovery_state(data):
    room, _ = bound(data)
    with room.lock: emit('recovery_state', room.recovery())


def active_round(room, data):
    if not room.manager.game or room.manager.game.phase == 'over' or data.get('round_id') != room.manager.round_id:
        raise ValueError('This recovery option is no longer available for that round.')


@socketio.on('cover_disconnected')
@guarded
def cover_disconnected(data):
    room, _ = bound(data, host=True)
    with room.lock:
        active_round(room, data)
        seat = data.get('player_id')
        remaining = room.disconnect_remaining(seat)
        if remaining is None: raise ValueError('That player is connected again.')
        if remaining > 0: raise ValueError('Give your friend 30 seconds to reconnect before enabling bot cover.')
        room.manager.cover_disconnected_player(seat)
        registry.activity(room)


@socketio.on('recover_bot')
@guarded
def recover_bot(data):
    room, _ = bound(data, host=True)
    with room.lock:
        active_round(room, data)
        room.manager.recover_bot(data.get('error_id'), data.get('mode'))
        registry.activity(room)


@socketio.on('claim_host')
@guarded
def claim_host(data):
    room, _ = bound(data)
    with room.lock:
        if data.get('round_id') != room.manager.round_id: raise ValueError('That room state is out of date.')
        remaining = room.disconnect_remaining(room.owners.get(room.host))
        if remaining is None or remaining > 0: raise ValueError('The host must be disconnected for 30 seconds before another player takes hosting.')
        room.host = session['identity']
        registry.activity(room)
        room.manager.recovery_notice='A connected player took over hosting after the previous host disconnected.'
        broadcast(room)


# Chat errors are isolated from game decision errors and never log message text.
def chat_guarded(fn):
    @wraps(fn)
    def handler(data=None):
        try:
            if not isinstance(data, dict): raise ValueError('Invalid chat request.')
            with registry.lock:
                return fn(data)
        except (ValueError, TypeError, KeyError) as exc:
            message = str(exc) if isinstance(exc, ValueError) else 'Invalid chat request.'
            emit('chat_error', {'message': message})
            return {'ok': False, 'error': message}
    return handler


def chat_member(room, seat):
    # Revalidate inside the room lock so a simultaneous leave cannot keep access.
    player = room.manager.lobby_players.get(seat)
    if (room.owners.get(session.get('identity')) != seat or
        room.connections.get(request.sid) != seat or not player or player['type'] != 'human'):
        raise ValueError('Only a seated human can use this table chat.')
    return player


@socketio.on('get_chat_history')
@chat_guarded
def get_chat_history(data):
    if not registry.allow(request.sid): raise ValueError('Wait a moment before refreshing chat.')
    room, seat = bound(data)
    with room.lock:
        chat_member(room, seat)
        emit('chat_history', room.chat.history())


@socketio.on('chat_send')
@chat_guarded
def chat_send(data):
    if set(data) - {'room_code', 'text', 'client_message_id'}:
        raise ValueError('The server supplies the chat sender and timestamp.')
    room, seat = bound(data)
    with room.lock:
        player = chat_member(room, seat)
        message, duplicate = room.chat.send(seat, player['name'], data.get('text'), data.get('client_message_id'))
        if not duplicate:
            registry.activity(room)
            socketio.emit('chat_message', message, to=room.code)
        return {'ok': True, 'message': message, 'duplicate': duplicate}
