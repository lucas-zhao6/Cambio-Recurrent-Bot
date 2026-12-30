"""The full game, direct invitations and practice have distinct entry points."""
from pathlib import Path

from tests.visibility_support import Client, server


def test_home_menu_and_invite_do_not_share_actions(server):
    host, guest = Client(server), Client(server)
    room = host.create()
    home = guest.http.get('/').get_data(as_text=True)
    invite = guest.http.get('/room/' + room.code).get_data(as_text=True)
    for action in ('id="show-create"', 'id="use-code"', 'id="solo"', 'href="/tutorial"'):
        assert action in home
        assert action not in invite
    assert 'id="exit-invite"' in invite
    assert 'id="join-btn"' in invite


def test_tutorial_uses_shared_practice_without_opening_a_room(server):
    client = server.app.test_client()
    response = client.get('/tutorial')
    assert response.status_code == 200
    html = response.get_data(as_text=True)
    assert 'class="full-guide"' in html
    assert '<iframe' not in html
    assert 'id="try-round" href="/tutorial/round" hidden' in html
    assert 'Try one round' in html
    assert '/static/js/solo.js' not in html and 'socket.io.min.js' not in html
    assert html.index('/static/js/tutorial.js') < html.index('/static/embed/table.js')
    assert '/static/js/house.js' not in html
    assert not server.registry.rooms


def test_tutorial_round_uses_private_table_without_the_portfolio_server(server):
    client = server.app.test_client()
    page = client.get('/tutorial/round')
    assert page.status_code == 200
    assert page.headers['X-Frame-Options'] == 'DENY'
    html = page.get_data(as_text=True)
    assert 'id="exit-round" href="/"' in html
    assert 'id="live-table"' in html
    for file in ['table.css', 'card-face.js', 'table.js']:
        assert Path('web/static/embed', file).read_text(encoding='utf-8') in html
    assert '/static/js/solo.js' not in html
    assert not server.registry.rooms


def test_live_game_has_both_reference_panels_and_end_confirmation(server, monkeypatch):
    host, friend = Client(server), Client(server)
    room = host.create()
    friend.join(room)
    monkeypatch.setattr(room.manager, '_launch', lambda: None)
    host.send('start_game')
    html = host.http.get('/room/' + room.code).get_data(as_text=True)
    assert html.count('class="reference-content"') == 2
    assert html.count('id="end-game"') == 1
    assert html.index('/static/js/card-motion.js') < html.index('/static/js/house.js')
    assert 'id="start-menu"' not in html


def test_deck_images_can_be_reused_without_a_seat_or_cached_game_data(server):
    client = server.app.test_client()
    for name in ('back', 'clubs-2'):
        art = client.get(f'/static/arcade/deck/{name}.webp')
        assert art.status_code == 200 and art.mimetype == 'image/webp'
        assert 'Set-Cookie' not in art.headers
        assert art.cache_control.private and art.cache_control.max_age == 86400
    for url in ('/static/arcade/deck/missing.webp', '/static/arcade/deck.js', '/room/INVALID'):
        assert client.get(url).cache_control.no_store


def test_arcade_fonts_are_ready_with_the_styles_and_cache_separately(server):
    client = server.app.test_client()
    fonts = client.get('/arcade-fonts.css')
    assert fonts.status_code == 200 and fonts.mimetype == 'text/css'
    assert fonts.data.count(b'data:font/woff2;base64,') == 2
    assert 'Set-Cookie' not in fonts.headers
    assert fonts.cache_control.private and fonts.cache_control.max_age == 86400
    for url in ('/', '/tutorial', '/room/INVALID'):
        page = client.get(url)
        assert page.cache_control.no_store
        html = page.get_data(as_text=True)
        assert html.index('href="/arcade-fonts.css"') < html.index('href="/static/css/arcade.css"')
