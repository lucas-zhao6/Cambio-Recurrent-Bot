"""In-memory room/seat ownership. Nothing here changes the game rules."""
from collections import deque
from dataclasses import dataclass, field
import secrets
import math
import threading
import time
import atexit
import logging

from web.house_manager import HouseManager
from web.chat import RoomChat


DISCONNECT_GRACE_SECONDS = 30


class RoomTransport:
    def __init__(self, socketio, code):
        self.socketio, self.code = socketio, code
        self.closed = False

    def emit(self, event, data, room=None):
        if not self.closed: self.socketio.emit(event, data, to=f'{self.code}:seat:{room}')

    def emit_public(self, event, data):
        if not self.closed: self.socketio.emit(event, data, to=self.code)


@dataclass
class Room:
    code: str
    host: str
    manager: HouseManager
    owners: dict = field(default_factory=dict)  # opaque browser identity -> seat
    bot_creators: dict = field(default_factory=dict)  # bot seat -> seat that added it
    connections: dict = field(default_factory=dict)  # socket -> seat
    touched: float = field(default_factory=time.monotonic)  # last meaningful human activity
    closed: bool = False
    disconnected_since: dict = field(default_factory=dict)
    grace_seconds: int = DISCONNECT_GRACE_SECONDS
    chat: RoomChat = field(default_factory=RoomChat)

    def __post_init__(self):
        self.manager.on_recovery_change = self.publish_recovery
        self.manager.on_wins_changed = self.publish_wins

    def publish_wins(self):
        self.manager.socketio.emit_public('presence', {'players': self.public(None)['players']})

    def disconnect_remaining(self, seat):
        since = self.disconnected_since.get(seat)
        if seat in self.connections.values() or since is None: return None
        return max(0, math.ceil(self.grace_seconds - (time.monotonic() - since)))

    def recovery(self):
        # Only public connection/control facts. No engine actor, phase, cards or revision.
        m = self.manager
        return {'round_id': m.round_id, 'active': m.game_active,
                'host_seat': self.owners.get(self.host), 'grace_seconds': self.grace_seconds,
                'disconnected': [{'id': pid, 'name': info['name'],
                                  'seconds_remaining': self.disconnect_remaining(pid),
                                  'covered': pid in m.covered_players}
                                 for pid, info in m.lobby_players.items()
                                 if info['type'] == 'human' and self.disconnect_remaining(pid) is not None],
                'bot_error': m.bot_error, 'quick_bots': m.quick_bots, 'notice': m.recovery_notice}

    def publish_recovery(self):
        self.manager.socketio.emit_public('recovery_state', self.recovery())


    @property
    def lock(self):
        return self.manager._lock

    def join_issue(self):
        """Admission for a new player. Returning seat owners bypass this check."""
        if self.manager.game_active:
            return 'This round has already started. Join after the host returns to the lobby.'
        if len(self.manager.lobby_players) >= 6:
            return 'This table is full (6 seats).'
        return None

    def can_rename(self, seat, player):
        if not seat or self.manager.game_active:
            return False
        if player['type'] == 'human':
            return player['id'] == seat
        return self.bot_creators.get(player['id']) == seat

    def public(self, identity):
        m = self.manager
        online = set(self.connections.values())
        seat = self.owners.get(identity)
        return {'code': self.code, 'players': [dict(p, connected=p['type'] != 'human' or pid in online,
                 can_rename=self.can_rename(seat, p),
                 host=pid == self.owners.get(self.host)) for pid, p in m.lobby_players.items()],
                'your_seat': seat, 'is_host': identity == self.host,
                'keep_cards_visible': m.keep_cards_visible if m.game_active else m.next_keep_cards_visible,
                'next_keep_cards_visible': m.next_keep_cards_visible,
                'active': m.game_active, 'can_start': 2 <= len(m.lobby_players) <= 6 and not m.game_active,
                'url': f'/room/{self.code}'}


class RoomRegistry:
    def __init__(self, socketio, max_rooms=100, ttl=1800, *, clock=time.monotonic, replay_store=None):
        self.socketio, self.max_rooms, self.ttl = socketio, max_rooms, ttl
        self.clock = clock
        self.replay_store = replay_store
        self.rooms = {}
        self.bindings = {}  # socket -> (room code, identity, seat)
        self.rates = {}
        self.lock = threading.RLock()
        self._sweeper = None
        self._stop = threading.Event()

    def activity(self, room):
        # All transport mutations use registry -> room lock order. Bot computation
        # never takes the registry lock and runs outside the manager's room lock.
        with self.lock, room.lock:
            if room.closed or self.rooms.get(room.code) is not room:
                raise ValueError('This table has closed. Create or join another table.')
            room.touched = self.clock()

    def close(self, room, reason):
        with self.lock, room.lock:
            if room.closed or self.rooms.get(room.code) is not room: return False
            room.closed = True
            room.manager.socketio.closed = True
            # reset invalidates both the round and control epoch of in-flight bots.
            room.manager.replay.finish('room_closed')
            room.manager.reset()
            sids = set(room.connections) | {sid for sid, b in self.bindings.items() if b[0] == room.code}
            for sid in sids:
                self.socketio.emit('room_closed', {'code':room.code, 'reason':reason}, to=sid)
                binding = self.bindings.pop(sid, None)
                seat = room.connections.get(sid) or (binding[2] if binding else None)
                self.socketio.server.leave_room(sid, room.code, namespace='/')
                if seat: self.socketio.server.leave_room(sid, f'{room.code}:seat:{seat}', namespace='/')
            room.connections.clear()
            room.owners.clear()
            room.bot_creators.clear()
            room.disconnected_since.clear()
            room.chat = RoomChat()
            room.host = None
            del self.rooms[room.code]
            return True

    def sweep(self):
        with self.lock:
            now = self.clock()
            if self.replay_store:
                try: self.replay_store.maintenance()
                except Exception: logging.getLogger(__name__).error('Replay retention cleanup failed')
            return sum(self.close(room, 'inactive') for room in list(self.rooms.values())
                       if now - room.touched >= self.ttl)

    def start_sweeper(self, interval=60):
        with self.lock:
            if self._sweeper and self._sweeper.is_alive(): return
            if interval <= 0: raise ValueError('Sweep interval must be positive.')
            self._stop.clear()
            def run():
                while not self._stop.wait(interval):
                    try: self.sweep()
                    except Exception: logging.getLogger(__name__).exception('Room cleanup failed')
            self._sweeper = threading.Thread(target=run, name='cambio-room-cleanup', daemon=True)
            self._sweeper.start()
            atexit.register(self.stop_sweeper)

    def stop_sweeper(self):
        self._stop.set()
        worker = self._sweeper
        if worker and worker is not threading.current_thread(): worker.join(timeout=2)

    def create(self, identity, name):
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 20:
            raise ValueError('Use a name between 1 and 20 characters.')
        with self.lock:
            self.sweep()
            if len(self.rooms) >= self.max_rooms:
                raise ValueError('The server is full. Please try later.')
            alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
            while True:
                code = ''.join(secrets.choice(alphabet) for _ in range(6))
                if code not in self.rooms: break
            room = Room(code, identity, HouseManager(RoomTransport(self.socketio, code)), touched=self.clock())
            room.manager.replay.store = self.replay_store
            self.rooms[code] = room
            self.claim(room, identity, name)
            return room

    def get(self, code):
        if not isinstance(code, str): raise ValueError('Enter a room code.')
        with self.lock:
            room = self.rooms.get(code.upper().strip())
            if room and self.clock() - room.touched >= self.ttl:
                self.close(room, 'inactive')
                room = None
            if not room or room.closed: raise ValueError('Room not found or expired. Check the code or create a table.')
            return room

    def claim(self, room, identity, name):
        with self.lock, room.lock:
            if self.get(room.code) is not room: raise ValueError('This table has closed.')
            if identity in room.owners: return room.owners[identity]
            issue = room.join_issue()
            if issue: raise ValueError(issue)
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 20:
                raise ValueError('Use a name between 1 and 20 characters.')
            seat = secrets.token_hex(12)
            room.manager.add_lobby_player(seat, name.strip(), 'human')
            room.owners[identity] = seat
            self.activity(room)
            return seat

    def allow(self, sid):
        now = time.monotonic()
        with self.lock:
            queue = self.rates.setdefault(sid, deque())
            while queue and queue[0] < now - 10: queue.popleft()
            if len(queue) >= 80: return False
            queue.append(now)
            return True
