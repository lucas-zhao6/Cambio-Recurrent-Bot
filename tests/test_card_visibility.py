"""Room-wide presentation privacy; game/bot knowledge is intentionally unchanged."""
from copy import deepcopy
import time
import pytest
from custom_game.engine import Action
from tests.visibility_support import Client, server, table, states, errors, manager, arranged


def assert_hidden(state):
    for card in state['own_hand'] + [c for p in state['opponents'] for c in p['cards']]:
        assert card['known'] is False
        assert not {'card','rank','suit','value'} & card.keys()


def play(m, kind, args=()):
    p=m.game.decision_player
    pid=next(pid for pid,index in m.human_players.items() if index==p)
    state=m.view(pid)
    assert m.submit_decision(pid, dict(kind=kind,args=list(args),revision=state['revision'],round_id=m.round_id))
    return [data for event,data,seat in m.socketio.messages if event=='house_state' and seat==pid][-1]


def test_setting_defaults_off_and_requires_bound_host(server, monkeypatch):
    room,a,b=table(server,monkeypatch,opening=True)
    assert room.public(a.identity)['next_keep_cards_visible'] is False
    before=deepcopy(room.manager.view(a.seat))
    outsider=Client(server);outsider.code=room.code
    for client in (b,outsider):
        assert errors(client.send('set_card_visibility',keep_cards_visible=True))
    for value in (None,0,1,'false',[],{}):
        assert errors(a.send('set_card_visibility',keep_cards_visible=value))
    a.socket.emit('set_card_visibility',dict(room_code='WRONG',keep_cards_visible=True))
    assert errors(a.received())
    result=a.send('set_card_visibility',keep_cards_visible=True)
    assert not errors(result)
    assert room.manager.next_keep_cards_visible is True
    assert room.manager.keep_cards_visible is False
    assert room.manager.view(a.seat)==before
    message=next(m['args'][0] for m in result if m['name']=='chat_message')
    assert message['system'] is True and message['text']=='Host turned card visibility on for the next game.'
    assert_hidden(room.manager.view(a.seat))


def test_reconnect_room_isolation_host_transfer_and_restart(server,monkeypatch):
    room,a,b=table(server,monkeypatch,opening=True)
    room2,c,d=table(server,monkeypatch,opening=True)
    c.received();d.received()
    a.send('set_card_visibility',keep_cards_visible=True)
    assert not c.received() and not d.received()
    assert room2.manager.next_keep_cards_visible is False
    a.socket.disconnect();room.disconnected_since[a.seat]=time.monotonic()-31
    b.send('claim_host',round_id=room.manager.round_id)
    resumed=Client(server,http=a.http);result=resumed.join(room)
    assert states(result)[-1]['keep_cards_visible'] is False
    assert errors(resumed.send('set_card_visibility',keep_cards_visible=False))
    room.manager.game.phase='over'
    b.send('play_again_same',round_id=room.manager.round_id)
    assert room.manager.keep_cards_visible is True
    assert list(room.manager.lobby_players)==[b.seat,a.seat]
    b.send('set_card_visibility',keep_cards_visible=False)
    assert room.manager.keep_cards_visible is True
    room.manager.game.phase='over'
    b.send('play_again',round_id=room.manager.round_id)
    assert room.manager.next_keep_cards_visible is False


def test_initial_peek_manual_ready_reconnect_and_waits_for_everyone():
    m=manager(opening=True)
    assert_hidden(m.view('you'))
    m.on_human_joined('you');first=m.socketio.messages[-1][1]
    assert first['phase']=='opening' and first['legal']==[]
    assert [(c['owner'],c['position']) for c in first['opening_cards']]==[(0,0),(0,1)]
    m.on_human_joined('you')
    assert m.socketio.messages[-1][1]['opening_cards']==first['opening_cards']
    m.acknowledge_opening('you',m.round_id)
    assert m.game.phase=='draw' and not m.view('you')['opening_cards']
    m.on_human_joined('you');assert not m.socketio.messages[-1][1]['opening_pending']
    assert m.view('other')['opening_pending']
    m.acknowledge_opening('other',m.round_id)
    assert m.game.phase=='action' and not m._opening_active
    assert m.view('you')['held'] and m.view('other')['held'] is None


@pytest.mark.parametrize('draw,kind,args', [('7C','peek',(0,2)),('8C','peek',(0,0)),
    ('9C','peek',(1,3)),('10C','peek',(1,0)),('KC','king_peek',(2,1,3))])
def test_powers_reveal_only_explicit_targets_once_to_actor(draw,kind,args):
    m=manager();m.game=arranged(draw=draw);m.set_card_visibility(False)
    play(m,'draw');play(m,'discard')
    result=play(m,kind,args)
    expected=([(0,args[0]),(args[1],args[2])] if kind=='king_peek' else [args])
    assert [(c['owner'],c['position']) for c in result['peek']]==expected
    for card in result['peek']:
        assert card['card']==str(m.game.observation(0).at(card['owner'],card['position']))
    assert_hidden(result)
    assert 'peek' not in m.view('other')
    other_states=[s for e,s,p in m.socketio.messages if e=='house_state' and p=='other']
    assert not any('peek' in s for s in other_states)
    for s in (result,m.view('other')):
        assert not any('peeked at' in line and ': ' in line for line in s['log'])
    m.send_state_to_player('you')
    assert 'peek' not in m.socketio.messages[-1][1]
    assert_hidden(m.socketio.messages[-1][1])


@pytest.mark.parametrize('choice', ['keep','confirm_swap'])
def test_checked_swap_decision_reconnect_and_motion_hide_faces(choice):
    m=manager();m.game=arranged(draw='KC');m.set_card_visibility(False)
    play(m,'draw');play(m,'discard');play(m,'king_peek',(2,1,3))
    m.on_human_joined('you')
    reconnect=m.socketio.messages[-1][1]
    assert reconnect['phase']=='king_decide' and 'peek' not in reconnect
    assert_hidden(reconnect)
    play(m,choice)
    assert_hidden(m.view('you'))
    assert m.game.observation(0).at(1,3) is not None


@pytest.mark.parametrize('draw,action,args', [('JC','swap',(0,0,1,2)),('QC','skip_power',()),
    ('7C','skip_power',()),('9C','skip_power',()),('KC','skip_power',())])
def test_blind_swaps_and_skipped_powers_never_create_peeks(draw,action,args):
    m=manager();m.game=arranged(draw=draw);m.set_card_visibility(False)
    play(m,'draw');play(m,'discard')
    result=play(m,action,args)
    assert 'peek' not in result
    assert_hidden(result)


def test_draw_replacement_public_discard_and_final_hands():
    m=manager();m.game=arranged(draw='7C');m.set_card_visibility(False)
    drawn=play(m,'draw')['held']
    assert drawn and m.view('other')['held'] is None
    result=play(m,'replace',(2,))
    assert 'peek' not in result and result['discard_top']
    assert_hidden(result)
    assert not any(' put ' in line or (' drew ' in line and 'hidden' not in line) for line in result['log'])
    assert m.game.observation(0).at(0,2) is not None
    m.game.phase='over'
    view=m.view('you')
    assert all(c['known'] for c in view['own_hand'])
    assert all(c['known'] for c in view['opponents'][0]['cards'])
    assert view['results']


def test_pending_toggle_never_changes_current_memory_visibility_or_bot_inputs():
    m=manager(visibility=True);m.game=arranged(draw='9C')
    play(m,'draw');play(m,'discard');play(m,'peek',(1,3))
    before=[m.game.observation(p,include_history=False) for p in range(2)]
    view=m.view('you')
    m.set_card_visibility(False)
    assert m.view('you')==view and m.keep_cards_visible is True
    assert m.next_keep_cards_visible is False
    assert [m.game.observation(p,include_history=False) for p in range(2)]==before


def test_private_snap_pass_does_not_change_opponents_snapshot_with_visibility_off():
    from tests.visibility_support import matching_world
    m=manager()
    # The injected world has three participants; keep table identities aligned.
    m.add_lobby_player('third','B','human');m._starter_queue=[];m.start_game()
    m._opening_active=False;m._opening_waiting.clear()
    m.game=matching_world();m.set_card_visibility(False)
    m.game.step(Action('discard'))
    m.game.step(Action('snap'))  # You also receive a blind snap opportunity.
    before=m.view('you')
    m._step(Action('snap'))
    assert m.view('you')==before


def test_legal_snaps_still_use_remembered_cards_with_visibility_off():
    from tests.visibility_support import matching_world
    m=manager()
    # The injected world has three participants; keep table identities aligned.
    m.add_lobby_player('third','B','human');m._starter_queue=[];m.start_game()
    m._opening_active=False;m._opening_waiting.clear()
    m.game=matching_world();m.set_card_visibility(False)
    m.game.step(Action('discard'))
    m.game.step(Action('snap'))
    state=m.view('other')
    assert_hidden(state)
    assert {'kind':'snap','args':[0]} in state['legal']
    assert m.game.observation(1).at(1,0).rank=='2'


def test_same_seat_tabs_sync_setting_and_private_peeks_without_replaying(server,monkeypatch):
    room,a,b=table(server,monkeypatch)
    a.join(room);b.join(room)
    twin=Client(server,http=a.http);twin.join(room)
    a.received();b.received();twin.received()
    a.send('set_card_visibility',keep_cards_visible=True)
    for client in (b,twin):
        result=client.received()
        assert next(m['args'][0] for m in result if m['name']=='lobby_state')['next_keep_cards_visible'] is True
        assert_hidden(room.manager.view(client.seat))
    room.manager.game=arranged(draw='9C')
    for kind,args in [('draw',[]),('discard',[]),('peek',[1,3])]:
        actor=states(a.act(room,dict(kind=kind,args=args)))[-1]
    own_twin=states(twin.received())[-1]
    assert actor['peek']==own_twin['peek']
    assert not any('peek' in state for state in states(b.received()))
    twin.socket.disconnect()
    resumed=Client(server,http=a.http)
    snapshot=states(resumed.join(room))[-1]
    assert 'peek' not in snapshot and snapshot['keep_cards_visible'] is False
    assert_hidden(snapshot)
