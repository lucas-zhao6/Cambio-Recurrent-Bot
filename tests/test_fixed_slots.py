from copy import deepcopy
from concurrent.futures import ThreadPoolExecutor
import random
import pytest
from custom_game.engine import Action, Game
from web.hand_slots import HandSlots
from tests.visibility_support import manager, arranged, server
from tests.test_snap_penalties import snapping


def setup():
    m=manager(visibility=True)
    m.game=snapping(arranged(own=('3C','4C','3D','6C'),draw='3S'))
    return m


def test_gap_filling_keeps_survivors_and_history_in_their_original_spots():
    m=setup();g=m.game;original=g.hands[0].copy()
    m._step(Action('snap',(0,1,2,3)))
    state=m.view('you')
    assert [c['position'] for c in state['own_hand']]==[1,3,0,2]
    assert m._slots().capacity==[4,4]
    assert g.hands[0][:2]==[original[1],original[3]]
    assert [a['return_position'] for a in state['snap_event']['attempts']]==[None,1,None,3]
    assert state['snap_event']['penalty_positions']==[0,2]
    assert any('penalty card at position 0' in x for x in state['log'])
    assert any('penalty card at position 2' in x for x in state['log'])
    assert not any('shift down' in x for x in state['log'])
    assert state['snap_event']==m.view('other')['snap_event']
    assert state['own_hand']==m.view('you')['own_hand']
    for c in state['own_hand']: assert not {'id','token','logical_position'} & c.keys()


def test_success_gap_and_reset_capacity():
    m=setup();m._step(Action('snap',(0,2)))
    assert [c['position'] for c in m.view('you')['own_hand']]==[1,3]
    assert m.view('you')['hand_capacity']==4
    m.restart_same_players()
    assert m.view('you')['hand_capacity']==4
    assert [c['position'] for c in m.view('you')['own_hand']]==[0,1,2,3]


def test_slot_translation_covers_every_target_shape_and_empty_targets():
    m=setup();m._step(Action('snap',(0,1,2,3)));slots=m._slots()
    cases=[('replace',[2],[3]),('peek',[0,0],[0,2]),('king_peek',[3,1,2],[1,1,2]),
           ('swap',[0,0,1,3],[0,2,1,3]),('swap',[0,0,0,1],[0,0,0,2]),('snap',[0,2],[2,3])]
    for kind,visual,logical in cases:
        assert slots.action_args(kind,visual,0,incoming=True)==logical
        assert slots.action_args(kind,logical,0)==visual
    m=setup();m._step(Action('snap',(0,2)))
    with pytest.raises(ValueError):m._slots().action_args('replace',[0],0,incoming=True)
    assert m._slots().action_args('replace',[3],0,incoming=True)==[1]


def test_history_translates_target_owner_and_freezes_public_failed_snap_memory():
    m=setup();m._step(Action('snap',(0,1,2,3)));s=m._slots();before=deepcopy(s.slots)
    assert s._line('You peeked at You (position 2): 7C.',before)=='You peeked at You (position 0): 7C.'
    assert s._line('Other peeked at You (position 3).',before)=='Other peeked at You (position 2).'
    assert s._line('Swapped You (position 2) ↔ Other (position 1).',before)=='Swapped You (position 0) ↔ Other (position 1).'
    assert s._line('You put 7C in position 2, discarding 3C (no power).',before)=='You put 7C in position 0, discarding 3C (no power).'
    old=m.view('you')['log'];s.slots[0].reverse()
    assert m.view('you')['log']==old


def test_concurrent_same_revision_cannot_reuse_a_freed_slot():
    m=setup();state=m.view('you');revision=m.game.revision
    request=dict(kind='snap',args=[0,2],round_id=m.round_id,revision=state['revision'])
    with ThreadPoolExecutor(max_workers=2) as pool:
        result=list(pool.map(lambda _:m.submit_decision('you',request),range(2)))
    assert result.count(True)==1
    assert [c['position'] for c in m.view('you')['own_hand']]==[1,3]
    assert m.game.revision==revision+1


def test_random_legal_play_preserves_slots_and_roundtrips_all_human_action_types():
    kinds=set()
    for seed in range(14):
        m=manager();rng=random.Random(seed);m.game=Game(('You','Other'),seed=seed);g=m.game
        m._opening_active=False
        capacities=[4,4]
        for turn in range(300):
            if g.phase=='over':break
            actor=g.decision_player;slots=m._slots();before=deepcopy(slots.slots)
            legal=g.observation(actor).legal
            for action in legal:
                visual=slots.action_args(action.kind,action.args,actor)
                assert slots.action_args(action.kind,visual,actor,incoming=True)==list(action.args)
            choices=[a for a in legal if a.kind not in ('call','skip_power','keep')] or legal
            action=rng.choice(choices);kinds.add(action.kind)
            m._step(action)
            assert all(a>=b for a,b in zip(slots.capacity,capacities));capacities=slots.capacity.copy()
            if action.kind!='snap': assert slots.slots==before
            assert all(len(s)==len(h) for s,h in zip(slots.slots,g.hands))
            for pid in m.human_players:
                state=m.view(pid)
                assert len({c['position'] for c in state['own_hand']})==len(state['own_hand'])
    assert {'replace','peek','swap','king_peek','confirm_swap','snap'}<=kinds


def test_nonidentity_snap_metadata_and_private_peek_use_visual_positions():
    m=setup();m._step(Action('snap',(0,1,2,3)));g=m.game
    while g.phase=='snap':m._step(Action('snap'))
    # Controlled next power keeps the compact hand and established visual map.
    g.actor=0;g.decision_player=0;g.phase='peek_own'
    m.keep_cards_visible=False
    state=m.view('you');token=g.hands[0][2]
    assert m.submit_decision('you',dict(kind='peek',args=[0,0],round_id=m.round_id,revision=state['revision']))
    messages=[d for event,d,pid in m.socketio.messages if event=='house_state' and pid=='you' and d.get('peek')]
    assert messages[-1]['peek'][0]['position']==0
    assert messages[-1]['peek'][0]['rank']==g.values[token].rank
    assert not any(d.get('peek') for event,d,pid in m.socketio.messages if event=='house_state' and pid=='other')
    assert 'peek' not in m.view('you')
    # One failed logical index 0 is public visual spot 1.
    g.actor=0;g.decision_player=0;g.phase='snap'
    m._step(Action('snap',(0,)))
    event=m.view('you')['snap_event']
    assert event['selected']==[1] and event['wrong']==[1] and event['correct']==[]
    assert event['attempts'][0]['return_position']==1


def test_transport_reconnect_and_empty_spot_rejection(server,monkeypatch):
    from tests.visibility_support import table,Client,errors,states
    room,alice,bob=table(server,monkeypatch,visibility=False)
    m=room.manager;m.game=snapping(arranged(own=('3C','4C','3D','6C'),draw='3S'))
    alice.act(room,dict(kind='snap',args=[0,2]))
    bob_state=states(bob.received())[-1]
    observed=next(o for o in bob_state['opponents'] if o['index']==0)
    assert [c['position'] for c in observed['cards']]==[1,3]
    assert all(not c['known'] for c in observed['cards'])
    alice.socket.disconnect()
    returning=Client(server,http=alice.http);returning.code=room.code;returning.seat=alice.seat
    snapshot=states(returning.send('join_room',name='Alice'))[-1]
    assert [c['position'] for c in snapshot['own_hand']]==[1,3]
    assert snapshot['hand_capacity']==4
    m.game.phase='action';m.game.actor=0;m.game.decision_player=0;m.game.held=m.game.deck.pop()
    revision=m.game.revision
    assert errors(returning.act(room,dict(kind='replace',args=[0])))
    assert m.game.revision==revision
    assert not errors(returning.act(room,dict(kind='replace',args=[3])))
    assert [c['position'] for c in m.view(alice.seat)['own_hand']]==[1,3]


def swap_manager():
    m=manager(visibility=False)
    m.game=snapping(arranged(own=('3C','4C','3D','6C'),other=('AH','3H','2H','4H'),draw='3S'))
    m._step(Action('snap',(0,1,2,3)))  # Refilled slots: logical order [1,3,0,2].
    m._step(Action('snap',(1,)))       # Opponent gap: visual slot 1 is empty.
    m.game.actor=0;m.game.decision_player=0
    return m


def send_visual(m,kind,args=()):
    state=m.view('you')
    return m.submit_decision('you',dict(kind=kind,args=list(args),round_id=m.round_id,revision=state['revision']))


@pytest.mark.parametrize('args',[(0,0,1,3),(0,0,0,1),(1,0,1,3)])
def test_visual_blind_swap_moves_exact_cards_across_nonidentity_hands(args):
    m=swap_manager();m.game.phase='blind_swap';g=m.game;slots=m._slots()
    assert list(args) in [a['args'] for a in m.view('you')['legal'] if a['kind']=='swap']
    a,i,b,j=args;ai=slots.slots[a].index(i);bj=slots.slots[b].index(j)
    ca,cb=g.hands[a][ai],g.hands[b][bj];before=deepcopy(slots.slots)
    assert send_visual(m,'swap',args)
    assert (g.hands[a][ai],g.hands[b][bj])==(cb,ca)
    assert slots.slots==before
    from tests.test_card_visibility import assert_hidden
    assert_hidden(m.view('you'));assert_hidden(m.view('other'))
    assert not any(s.get('peek') for e,s,p in m.socketio.messages if e=='house_state')


@pytest.mark.parametrize('choice',['keep','confirm_swap'])
def test_gapped_king_candidates_peek_reconnect_and_confirmation_use_visual_slots(choice):
    from tests.test_card_visibility import assert_hidden
    m=swap_manager();g=m.game;g.phase='king_target';slots=m._slots()
    initial=m.view('you');old=g.revision
    for action in initial['legal']:
        if action['kind']=='king_peek':
            own,q,pos=action['args'];assert own in slots.slots[0] and pos in slots.slots[q]
    assert not send_visual(m,'king_peek',(0,1,1))  # Empty opponent spot.
    assert g.revision==old
    own_token=g.hands[0][slots.slots[0].index(0)];other_token=g.hands[1][slots.slots[1].index(3)]
    assert send_visual(m,'king_peek',(0,1,3))
    state=[s for e,s,p in m.socketio.messages if e=='house_state' and p=='you'][-1]
    assert state['king_targets']==[0,1,3]
    assert [(c['owner'],c['position'],c['card']) for c in state['peek']]==[(0,0,str(g.values[own_token])),(1,3,str(g.values[other_token]))]
    assert_hidden(state);assert_hidden(m.view('other'))
    assert not any(s.get('peek') for e,s,p in m.socketio.messages if e=='house_state' and p=='other')
    m.on_human_joined('you');reconnected=m.socketio.messages[-1][1]
    assert reconnected['king_targets']==[0,1,3] and 'peek' not in reconnected
    assert_hidden(reconnected)
    assert not m.submit_decision('you',dict(kind='confirm_swap',args=[],round_id=m.round_id,revision=initial['revision']))
    assert send_visual(m,choice)
    expected=(other_token,own_token) if choice=='confirm_swap' else (own_token,other_token)
    assert (g.hands[0][slots.slots[0].index(0)],g.hands[1][slots.slots[1].index(3)])==expected
    assert not m.view('you')['king_targets'];assert_hidden(m.view('you'))
