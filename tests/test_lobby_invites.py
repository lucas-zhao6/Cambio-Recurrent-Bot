"""Invite links, reserved browser seats and public lobby portraits."""
from tests.visibility_support import Client, errors, server


def test_invite_does_not_claim_or_expose_a_seat(server):
    host, guest = Client(server), Client(server)
    room = host.create("Private host name")
    url = '/room/' + room.code
    html = guest.http.get(url).get_data(as_text=True)
    assert 'data-view="invite"' in html
    assert 'Enter your name to join' in html
    assert 'id="create-btn"' not in html and 'id="room-code"' not in html
    assert 'Private host name' not in html
    guest.code = room.code
    assert errors(guest.send('join_room'))
    assert len(room.owners) == 1
    guest.join(room)
    assert 'data-view="resume"' in guest.http.get(url).get_data(as_text=True)
    assert not errors(guest.send('join_room'))
    assert len(room.owners) == 2
    guest.send('leave_table')
    assert 'data-view="invite"' in guest.http.get(url).get_data(as_text=True)
    host.send('leave_table')
    expired = guest.http.get(url)
    assert expired.status_code == 404
    assert 'data-view="expired"' in expired.get_data(as_text=True)


def test_portraits_fill_vacancies_without_changing_other_players(server):
    a, b, c = Client(server), Client(server), Client(server)
    room = a.create()
    b.join(room)
    c.join(room, 'Charlie')
    for name in ('Ann', 'Robin', 'Sam'):
        a.send('add_player', name=name, type='balanced')

    def portraits():
        return {p['id']: p['portrait'] for p in room.public(a.identity)['players']}

    before = portraits()
    assert set(before.values()) == set(range(6))
    b.send('leave_table')
    a.send('add_player', name='New bot', type='balanced')
    after = portraits()
    assert set(after.values()) == set(range(6))
    assert all(after[k] == value for k, value in before.items() if k != b.seat)


def test_full_and_active_invites_warn_before_name_entry(server, monkeypatch):
    host, guest = Client(server), Client(server)
    room = host.create()
    url = '/room/' + room.code
    for i in range(5):
        host.send('add_player', name=f'Bot {i}', type='balanced')
    html = guest.http.get(url).get_data(as_text=True)
    assert 'data-view="busy"' in html and 'table is full' in html
    assert 'data-view="resume"' in host.http.get(url).get_data(as_text=True)
    host.send('remove_player', player_id=next(reversed(room.manager.lobby_players)))
    assert 'data-view="invite"' in guest.http.get(url).get_data(as_text=True)
    monkeypatch.setattr(room.manager, '_launch', lambda: None)
    host.send('start_game')
    html = guest.http.get(url).get_data(as_text=True)
    assert 'data-view="busy"' in html and 'round has already started' in html
    assert 'game-body' in host.http.get(url).get_data(as_text=True)
