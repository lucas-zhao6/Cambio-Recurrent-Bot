"""Guessable own-card snaps, bounded transport, privacy and finite-deck penalties."""
from collections import Counter
import json
import pytest
from custom_game.engine import Action,Game,full_deck,RULES_VERSION
from tests.visibility_support import manager,arranged,server,table,states


def snapping(g):
    g.step(Action('draw'));g.step(Action('discard'))
    if g.phase!='snap':g.step(Action('skip_power'))
    assert g.phase=='snap' and g.decision_player==0
    return g


def conserve(g):
    tokens=[t for h in g.hands for t in h]+g.deck+g.discard+([g.held] if g.held is not None else [])
    assert len(tokens)==len(set(tokens))==54
    assert Counter(g.values[t] for t in tokens)==Counter(full_deck())


def test_mixed_selection_checks_original_rank_and_never_removes_wrong_cards():
    g=snapping(arranged(own=('3C','4C','3D','6C'),draw='3S'))
    before=g.hands[0].copy()
    g.step(Action('snap',(0,1,2,3)))
    assert g.hands[0][:2]==[before[1],before[3]]
    assert all(t not in g.hands[0] for t in (before[0],before[2]))
    assert len(g.hands[0])==4
    assert {k:g.last_snap[k] for k in ('player','selected','correct','wrong','penalty_positions','unserved_penalties')}==dict(player=0,selected=[0,1,2,3],correct=[0,2],wrong=[1,3],penalty_positions=[2,3],unserved_penalties=0)
    assert [a['position'] for a in g.last_snap['attempts']]==[0,1,2,3]
    assert g.last_snap['target_rank']=='3'
    assert g.discard[-1]==before[2]  # Last successful presented attempt stays on top.
    for p in range(2):
        assert all(g.observation(p).at(0,i) is None for i in (2,3))
    assert all(before[3] in known for known in g.known)
    conserve(g)


def test_every_wrong_card_stays_and_adds_one_unseen_card():
    g=snapping(arranged(draw='2S'));before=g.hands[0].copy()
    g.step(Action('snap',(0,1,2,3)))
    assert g.hands[0][:4]==before and len(g.hands[0])==8
    assert g.last_snap['wrong']==[0,1,2,3]
    for p in range(2):assert all(g.observation(p).at(0,i) is None for i in range(4,8))
    assert any('revealing 5C' in line for line in g.history(1))
    assert any('revealing 6C' in line for line in g.history(1))
    conserve(g)


def test_unknown_correct_guess_is_accepted_and_revealed_only_on_discard():
    g=snapping(arranged(own=('4C','5C','3C','6C'),draw='3S'))
    token=g.hands[0][2]
    assert g.observation(0).at(0,2) is None
    assert Action('snap',(2,)) not in g.observation(0).legal
    assert 2 in g.observation(0).snap_targets
    g.step(Action('snap',(2,)))
    assert g.discard[-1]==token and len(g.hands[0])==3
    assert all(token in k for k in g.known)


def test_rank_not_point_value_and_all_king_suits_match():
    g=snapping(arranged(own=('JS','QC','KS','10C'),draw='10S'))
    g.step(Action('snap',(0,1,2,3)))
    assert g.last_snap['correct']==[3] and g.last_snap['wrong']==[0,1,2]
    g=snapping(arranged(own=('KH','KD','KC','6C'),draw='KS'))
    g.step(Action('snap',(0,1,2)))
    assert len(g.hands[0])==1 and not g.last_snap['wrong']


@pytest.mark.parametrize('args',[(0,0),(2,1),(-1,),(4,),(True,),('0',)])
def test_bad_targets_are_rejected_atomically(args):
    g=snapping(arranged());before=g.clone()
    with pytest.raises((ValueError,TypeError)):g.step(Action('snap',args))
    assert g.hands==before.hands and g.deck==before.deck and g.revision==before.revision


def test_every_nonempty_player_gets_opportunity_without_a_known_match():
    g=snapping(arranged(draw='2S'))
    assert g.observation(0).legal==(Action('snap'),)
    assert g.observation(0).snap_targets==(0,1,2,3)
    g.step(Action('snap'))
    assert g.phase=='snap' and g.decision_player==1
    g.step(Action('snap'));assert g.phase=='call'


@pytest.mark.parametrize('visible',[False,True])
def test_human_transport_all_slots_independent_of_memory_or_hidden_ranks(visible):
    m=manager(visibility=visible);m.game=snapping(arranged(draw='2S'))
    first=m.view('you')
    assert first['snap_targets']==[0,1,2,3]
    assert [a['args'] for a in first['legal']]==[[],[0],[1],[2],[3]]
    m.game.known[0].difference_update(m.game.hands[0])
    assert m.view('you')['legal']==first['legal']
    assert m.view('other')['legal']==[] and m.view('other')['snap_targets']==[]
    s=m.view('you');assert m.submit_decision('you',dict(kind='snap',args=[0,1,2,3],round_id=m.round_id,revision=s['revision']))
    assert len(m.view('you')['own_hand'])==8
    assert all(not c['known'] for c in m.view('you')['own_hand'][4:])
    assert all(not c['known'] for c in m.view('other')['opponents'][0]['cards'][4:])


def test_large_hand_subset_transport_is_linear_and_accepts_more_than_four_targets():
    m=manager();g=snapping(arranged());m.game=g
    for _ in range(8):g.hands[0].append(g.deck.pop())
    s=m.view('you');assert len(s['legal'])==13 and len(s['snap_targets'])==12
    selected=list(range(8));assert m.submit_decision('you',dict(kind='snap',args=selected,round_id=m.round_id,revision=s['revision']))
    assert g.last_snap['selected']==selected
    conserve(g)


def test_recycle_keeps_top_discard_retires_tokens_and_hides_penalty_faces():
    g=snapping(arranged(draw='2S'));old=g.deck[:];top=g.discard[-1]
    g.discard=old+[top];g.deck=[]
    for token in old:g.reveal(token)
    g.step(Action('snap',(2,3)))
    assert g.discard==[top] and len(g.hands[0])==6
    assert all(t>=54 for t in g.hands[0][-2:])
    assert all(g.observation(p).at(0,i) is None for p in range(2) for i in (4,5))
    conserve(g)


def test_finite_deck_exhaustion_ends_round_and_records_unserved_penalties():
    g=snapping(arranged(draw='2S'));g.hands[1].extend(g.deck);g.deck=[]
    before=g.hands[0].copy();g.step(Action('snap',(2,3)))
    assert g.phase=='over' and g.hands[0]==before
    assert g.last_snap['unserved_penalties']==2
    assert len(g.scores())==2
    conserve(g)


def test_empty_hand_does_not_win_mid_snap_and_cambio_starts_on_next_turn():
    g=snapping(arranged(own=('3C','4C','5C','6C'),draw='3S'))
    g.hands[1].extend(g.hands[0][1:]);g.hands[0]=g.hands[0][:1]
    g.step(Action('snap',(0,)))
    assert g.phase=='snap' and g.caller is None
    g.step(Action('snap'));g.step(Action('continue'))
    for _ in range(20):
        if g.caller==0:break
        obs=g.observation(g.decision_player)
        g.step(next((a for a in obs.legal if a.kind=='continue'),obs.legal[0]))
    assert g.caller==0 and g.phase!='over'
    conserve(g)


def test_penalty_action_replays_deterministically_and_records_structured_outcome(tmp_path):
    from web.replays import ReplayStore,read_records
    tmp_path.chmod(0o700);m=manager();m.game=snapping(arranged(draw='2S'))
    m.replay.store=ReplayStore(tmp_path);m.replay.start();episode=m.replay.episode
    before=m.game.clone();m._step(Action('snap',(1,2,3)));before.step(Action('snap',(1,2,3)))
    assert m.game.hands==before.hands==m.replay.shadow.hands
    records=[r for _,r in read_records(m.replay.store.db,episode,'frames')]
    action=next(r for r in records if r['event']=='action')
    assert action['data']['snap_result']['wrong']==[1,2,3]
    assert action['data']['snap_result']['penalty_positions']==[4,5,6]
    assert records[0]['data']['rules']==RULES_VERSION
    assert action['observations'][1]['snap_targets']==[0,1,2,3]
    assert all(c is None for c in (m.replay.shadow.observation(1).at(0,i) for i in (4,5,6)))


def test_student_capacity_guard_still_rejects_growth_without_substitution():
    from web.student_policy import StudentPolicy,StudentUnavailable
    g=snapping(arranged());g.step(Action('snap',(2,3)))
    policy=StudentPolicy(1,2);obs=g.observation(1,False)
    policy.queue_observation(obs)
    with pytest.raises(StudentUnavailable):policy.choose(obs)
    assert policy.agent is None


@pytest.mark.parametrize('draw,action',[
    ('7S',Action('peek',(0,11))),('8S',Action('peek',(0,11))),
    ('9S',Action('peek',(1,11))),('10S',Action('peek',(1,11))),
    ('JS',Action('swap',(0,11,1,11))),('QS',Action('swap',(0,11,1,11))),
    ('KS',Action('king_peek',(11,1,11))),('KC',Action('king_peek',(11,1,11))),
])
def test_powers_target_appended_slots_and_keep_private_peeks_private(draw,action):
    m=manager();g=arranged(draw=draw);m.game=g
    m._step(Action('draw'))
    for hand in g.hands:
        hand.extend(g.deck.pop() for _ in range(8))
    m._hand_slots=None  # The fixture manually replaced the dealt layout.
    m._step(Action('discard'))
    assert action in g.observation(0).legal
    m._step(action)
    if action.kind in ('peek','king_peek'):
        peek=m._pending_peeks['you'];assert any(c['position']==11 for c in peek)
        assert 'other' not in m._pending_peeks
        assert all(not c['known'] for c in m.view('other')['opponents'][0]['cards'][4:])
    if action.kind=='king_peek':m._step(Action('confirm_swap'))
    assert g.phase=='snap' and g.observation(0).snap_targets==tuple(range(12))
    conserve(g)


def test_joker_match_uses_rank_and_accepts_a_blind_guess():
    g=snapping(arranged(own=('3C','4C','Joker','6C'),draw='Joker'))
    token=g.hands[0][2];assert token not in g.known[0]
    g.step(Action('snap',(2,)));assert token not in g.hands[0]
    assert g.last_snap['correct']==[2] and not g.last_snap['wrong']
    conserve(g)


def test_partial_penalty_exhaustion_never_duplicates_or_replaces_cards():
    g=snapping(arranged(draw='2S'));g.hands[1].extend(g.deck[1:]);g.deck=g.deck[:1]
    before=g.hands[0].copy();g.step(Action('snap',(0,1,2)))
    assert g.phase=='over' and g.hands[0][:4]==before and len(g.hands[0])==5
    assert g.last_snap['penalty_positions']==[4] and g.last_snap['unserved_penalties']==2
    conserve(g)


def test_normal_draw_exhaustion_uses_same_finite_deck_rule():
    g=arranged();g.hands[1].extend(g.deck);g.deck=[]
    g.step(Action('draw'));assert g.phase=='over' and g.held is None
    conserve(g)


def test_maximum_hand_has_a_linear_human_action_domain():
    m=manager();g=snapping(arranged());m.game=g
    g.hands[0].extend(g.deck);g.deck=[]
    g.hands[0].extend(g.hands[1]);g.hands[1]=[]
    view=m.view('you');assert len(view['snap_targets'])==53 and len(view['legal'])==54
    assert len(g.observation(0).legal)<=16
    assert len(json.dumps(view))<16384
    conserve(g)


@pytest.mark.parametrize('visible',[False,True])
def test_penalty_reconnect_and_stale_submission_are_safe(server,monkeypatch,visible):
    from tests.visibility_support import Client
    room,a,b=table(server,monkeypatch,visibility=visible)
    room.manager.game=snapping(arranged(draw='2S'))
    room.manager._broadcast();a.received();b.received()
    old=room.manager.view(a.seat)
    payload=dict(kind='snap',args=[0,1],revision=old['revision'],round_id=old['round_id'])
    a.act(room,payload=payload)
    assert len(room.manager.game.hands[0])==6
    before=room.manager.game.clone();a.act(room,payload=payload)
    assert room.manager.game.revision==before.revision and room.manager.game.hands==before.hands
    twin=Client(server,http=a.http);view=states(twin.join(room))[-1]
    assert len(view['own_hand'])==6 and all(not c['known'] for c in view['own_hand'][4:])
    other=room.manager.view(b.seat)
    assert all(not c['known'] for c in other['opponents'][0]['cards'][4:])


@pytest.mark.parametrize('visible',[False,True])
def test_failed_attempts_are_public_for_every_viewer_and_survive_reconnect(server,monkeypatch,visible):
    from tests.visibility_support import Client
    room,a,b=table(server,monkeypatch,visibility=visible)
    m=room.manager;m.game=snapping(arranged(draw='2S'))
    before=m.game.hands[0].copy()
    a.act(room,action={'kind':'snap','args':[2,3]})
    event=m.view(a.seat)['snap_event']
    assert event==m.view(b.seat)['snap_event']
    assert [x['card']['rank'] for x in event['attempts']]==['5','6']
    for p in range(2):
        obs=m.game.observation(p,include_history=False)
        assert obs.at(0,2).rank=='5' and obs.at(0,3).rank=='6'
        assert all(t in m.game.known[p] for t in before[2:])
        assert obs.at(0,4) is None and obs.at(0,5) is None
    twin=Client(server,http=b.http);resumed=states(twin.join(room))[-1]
    assert resumed['snap_event']==event
    assert any('revealing 5C' in line for line in resumed['log'])
    assert resumed['opponents'][0]['cards'][2]['known'] is visible
    assert not resumed['opponents'][0]['cards'][4]['known']
    b.act(room,action={'kind':'snap','args':[]})
    assert m.view(a.seat)['snap_event']==event  # A private pass creates no event.


def test_public_attempt_reveal_is_in_every_replay_observation(tmp_path):
    from web.replays import ReplayStore,read_records
    tmp_path.chmod(0o700);m=manager();m.game=snapping(arranged(draw='2S'))
    token=m.game.hands[0][3]
    m.replay.store=ReplayStore(tmp_path);m.replay.start();episode=m.replay.episode
    m._step(Action('snap',(3,)))
    records=[r for _,r in read_records(m.replay.store.db,episode,'frames')]
    frame=next(r for r in records if r['event']=='action')
    result=frame['data']['snap_result']
    assert result==m.game.last_snap
    assert result['attempts'][0]['card']=={'rank':'6','suit':'Clubs'}
    for obs in frame['observations']:
        assert dict(obs['seen'])[token]=={'rank':'6','suit':'Clubs'}
        assert m.game.hands[0][-1] not in dict(obs['seen'])
    assert records[0]['data']['action_schema']=='custom-game-action-v3-public-snap-attempts'


def test_student_observation_receives_public_failure_without_capacity_growth():
    from web.student_policy import StudentPolicy
    m=manager();m.game=snapping(arranged(own=('3C','4C','5C','6C'),draw='3S'))
    policy=StudentPolicy(1,2);m.policies[1]=policy
    m._step(Action('snap',(0,1)))  # One leaves, one penalty: capacity remains four.
    queued=policy._pending[-1]
    assert queued.at(0,0).rank=='4' and queued.at(0,0).suit=='Clubs'
    assert queued.at(0,3) is None
    assert not policy._error


def test_attempt_order_keeps_original_target_after_wrong_face_is_shown():
    g=snapping(arranged(own=('4C','3C','4D','6C'),draw='3S'))
    g.step(Action('snap',(0,1,2)))
    assert [(a['position'],a['correct']) for a in g.last_snap['attempts']]==[(0,False),(1,True),(2,False)]
    assert g.last_snap['target_rank']=='3' and g.values[g.discard[-1]].rank=='3'
    assert g.last_snap['wrong']==[0,2]
    assert all(g.observation(p).at(0,0).rank=='4' and g.observation(p).at(0,1).rank=='4' for p in range(2))
    conserve(g)
