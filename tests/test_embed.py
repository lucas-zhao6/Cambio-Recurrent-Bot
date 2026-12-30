"""Production embed routing, frame boundaries, and unchanged private seats."""
from pathlib import Path
import hashlib
import pytest

from web.app import app, socketio, registry
from web.production import configure
from web.embed import install_embed
from web.student_policy import CHECKPOINT_SHA256

configure(app, socketio, registry, environ={
    'CAMBIO_SECRET_KEY': 'local-tests-only-not-a-production-secret-12345',
    'CAMBIO_PUBLIC_ORIGIN': 'https://cambio.lucas-zhao.com',
})
install_embed(app)
BASE = 'https://cambio.lucas-zhao.com'


def test_health_reports_the_verified_student():
    response = app.test_client().get('/healthz', base_url=BASE)
    assert response.get_json() == {'status': 'ok'}
    assert response.headers['X-Cambio-Student-SHA256'] == CHECKPOINT_SHA256


def test_embed_is_only_frameable_page():
    client = app.test_client()
    response = client.get('/embed', base_url=BASE)
    assert response.status_code == 200
    assert 'X-Frame-Options' not in response.headers
    assert response.headers['Content-Security-Policy'] == (
        "frame-ancestors 'self' https://lucas-zhao.com https://www.lucas-zhao.com")
    cookie = response.headers['Set-Cookie']
    assert all(value in cookie for value in ['__Host-cambio=', 'Secure', 'HttpOnly', 'SameSite=Lax'])
    for path in ['/', '/healthz', '/room/INVALID']:
        response = client.get(path, base_url=BASE)
        assert response.headers['X-Frame-Options'] == 'DENY'
    assert client.get('/embed-assets/../../app.py', base_url=BASE).status_code == 404
    assert client.get('/static/embed/index.html', base_url=BASE).headers['X-Frame-Options'] == 'DENY'


@pytest.mark.parametrize('asset', ['table.js','table.css','motion.js','playback.js','card-face.js','card-face.css'])
def test_embed_assets(asset):
    assert app.test_client().get('/embed-assets/' + asset, base_url=BASE).status_code == 200


def test_tutorial_and_room_share_the_gameplay_client():
    html = app.test_client().get('/embed', base_url=BASE).get_data(as_text=True)
    for name in ('house-playback', 'house', 'card-preview', 'table-preview'):
        assert html.count(f'src="/static/js/{name}.js"') == 1
    assert html.index('/static/js/tutorial.js') < html.index('/embed-assets/table.js')
    assert '/static/css/arcade-shell.css' in html
    assert '/embed-assets/motion.js' not in html
    assert '/embed-assets/playback.js' not in html


def test_embedded_scoreboard_links_to_the_full_game_without_a_rematch():
    html = app.test_client().get('/embed?play=1', base_url=BASE).get_data(as_text=True)
    scoreboard = html.split('id="game-over"', 1)[1].split('</section>', 1)[0]
    assert '<button' not in scoreboard
    assert scoreboard.count('<a ') == 1
    assert 'href="https://cambio.lucas-zhao.com/"' in scoreboard


def test_other_origins_cannot_use_game_transport():
    for origin in ['https://evil.example', 'https://lucas-zhao.com']:
        result = app.test_client().get('/socket.io/?EIO=4&transport=polling', base_url=BASE,
                                      headers={'Origin': origin})
        assert result.status_code == 400  # Only the iframe's own game origin connects.


def test_two_embed_visitors_have_private_opd_tables():
    clients, rooms = [], []
    try:
        for _ in range(2):
            http = app.test_client(); http.get('/embed', base_url=BASE)
            client = socketio.test_client(app, flask_test_client=http,
                                         headers={'Host':'cambio.lucas-zhao.com'})
            assert client.is_connected(); clients.append(client)
            client.emit('create_room', {'name':'You'})
            room = next(item['args'][0] for item in client.get_received() if item['name']=='room_joined')
            rooms.append(room)
            client.emit('add_player', {'room_code':room['code'], 'name':'OPD student', 'type':'opd_student_v15'})
            client.get_received()
            client.emit('start_game', {'room_code':room['code']}); client.get_received()
            client.emit('join_game', {'room_code':room['code']})
            state = next(item['args'][0] for item in client.get_received() if item['name']=='house_state')
            assert len(state['opponents']) == 1 and state['opponents'][0]['name'] == 'OPD student'
            assert state['phase']=='opening' and len(state['opening_cards'])==2
            assert not any(c['known'] for c in state['own_hand'])
            assert not any(c['known'] for c in state['opponents'][0]['cards'])
        assert rooms[0]['code'] != rooms[1]['code']
        clients[0].emit('decision', {'room_code':rooms[1]['code'], 'decision':{'kind':'draw'}})
        assert any(item['name']=='error' for item in clients[0].get_received())
    finally:
        for client, room in zip(clients,rooms):
            client.emit('leave_table', {'room_code':room['code']})
            if client.is_connected(): client.disconnect()
    assert hashlib.sha256(Path('distillation/student-v15.npz').read_bytes()).hexdigest() == CHECKPOINT_SHA256
