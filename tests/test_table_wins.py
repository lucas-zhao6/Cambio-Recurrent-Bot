"""Table-local totals follow participant IDs, never names or rotating indices."""
from custom_game.engine import Action
from tests.visibility_support import Client, server, table, manager, states, errors
from tests.test_round_setup import finish


def exhaust(m, cards):
    """End through the actual empty-deck action with controlled hand scores."""
    m._opening_active=False
    m._opening_waiting.clear()
    g=m.game
    tokens={str(card): token for token, card in g.values.items()}
    g.hands=[[tokens[card]] for card in cards]
    m._hand_slots=None  # Controlled fixture replaces the entire deal.
    g.deck=[];g.discard=[];g.held=None
    g.phase='draw';g.actor=0;g.decision_player=0
    m._step(Action('draw'))
    assert g.phase=='over'
    m._broadcast()


def totals(m):
    return {pid:p['wins'] for pid,p in m.lobby_players.items()}


def test_tied_winners_count_once_despite_completion_broadcast_and_view_repetition():
    m=manager()
    exhaust(m,['AC','AD'])
    assert totals(m)=={'you':1,'other':1}
    for _ in range(4):
        assert not m._record_completed_round()
        m._broadcast()
        m.on_human_joined('you')
        assert m.view('you')['your_wins']==1
    assert totals(m)=={'you':1,'other':1}
    assert [p['wins'] for p in m.view('you')['results']]==[1,1]


def test_rotation_rematch_and_normal_cambio_finish_keep_identity_totals():
    m=manager()
    exhaust(m,['AC','2D'])
    m.restart_same_players()
    assert tuple(m.lobby_players)==('other','you')
    exhaust(m,['AC','2D'])
    assert totals(m)=={'you':1,'other':1}
    m.restart_same_players()
    finish(m)
    assert m.game.caller is not None
    expected={pid:1+int(i in m.game.winners()) for i,pid in enumerate(m._round_players)}
    assert totals(m)==expected


def test_reconnect_and_temporary_cover_keep_human_credit(server,monkeypatch):
    room,a,b=table(server,monkeypatch);m=room.manager
    b.socket.disconnect()
    m.cover_disconnected_player(b.seat)
    exhaust(m,['2C','AD'])
    again=Client(server,http=b.http)
    state=states(again.join(room))[-1]
    assert again.seat==b.seat and state['your_wins']==1
    assert totals(m)=={a.seat:0,b.seat:1}
    assert [p['wins'] for p in room.public(a.identity)['players']]==[0,1]
    assert not errors(a.send('play_again_same',round_id=m.round_id))
    assert m.view(b.seat)['your_wins']==1


def test_bot_ties_publish_to_every_client_and_survive_return_to_lobby(server,monkeypatch):
    room,a,b=table(server,monkeypatch,bots=True);m=room.manager
    bot=next(pid for pid,p in m.lobby_players.items() if p['type']!='human')
    a.received();b.received()
    exhaust(m,['AC','2D','AH'])
    assert totals(m)=={a.seat:1,b.seat:0,bot:1}
    for client in (a,b):
        messages=client.received()
        presence=[msg['args'][0] for msg in messages if msg['name']=='presence'][-1]
        assert {p['id']:p['wins'] for p in presence['players']}==totals(m)
    assert not errors(a.send('play_again',round_id=m.round_id))
    assert not m.game_active and totals(m)=={a.seat:1,b.seat:0,bot:1}
    lobby=a.send('join_room',name='Alice')
    assert [msg['args'][0]['players'] for msg in lobby if msg['name']=='lobby_state'][-1][0]['wins']==1


def test_removed_human_and_bot_names_start_fresh_and_new_table_resets(server,monkeypatch):
    room,a,b=table(server,monkeypatch,bots=True);m=room.manager
    bot=next(pid for pid,p in m.lobby_players.items() if p['type']!='human')
    exhaust(m,['AC','AD','AH'])
    a.send('play_again',round_id=m.round_id)
    b.socket.disconnect()
    assert not errors(a.send('remove_player',player_id=b.seat))
    assert not errors(a.send('remove_player',player_id=bot))
    replacement=Client(server);replacement.join(room,'Bob')
    assert replacement.seat!=b.seat
    assert not errors(a.send('add_player',name='Robin',type='balanced',wins=999))
    new_bot=next(pid for pid,p in m.lobby_players.items() if p['type']!='human')
    assert new_bot!=bot
    assert totals(m)=={a.seat:1,replacement.seat:0,new_bot:0}
    fresh=Client(server).create('Alice')
    assert [p['wins'] for p in fresh.manager.lobby_players.values()]==[0]


def test_abandoned_round_does_not_count():
    m=manager()
    m.restart_same_players()
    assert set(totals(m).values())=={0}
    assert not m._record_completed_round()
    m.reset()
    assert not m._record_completed_round()
