"""Native information-set, variable-slot and bounded-search contracts."""
from collections import Counter
import random
import pytest
from custom_game.engine import Action, Game
from custom_game.belief import unseen_cards, sample_world
from custom_game.policies import DecisionModel, win_credit
from custom_game.rollout import ActionStats, information_key
from custom_game.rollout_baseline import RolloutAgent
from tests.test_non_neural_rules import KINDS, policy
from tests.test_snap_penalties import snapping, conserve
from tests.visibility_support import arranged


def large_power(phase):
    power={'action':'2S','peek_own':'7S','peek_other':'9S','blind_swap':'JS',
           'king_target':'KS','king_decide':'KS'}[phase]
    g=arranged(draw=power)
    g.step(Action('draw'))
    for h in g.hands:
        h.extend(g.deck.pop() for _ in range(8))
    if phase!='action':g.step(Action('discard'))
    if phase=='king_decide':g.step(Action('king_peek',(11,1,11)))
    # A bounded final round makes default search budgets reproducible without
    # reducing root candidate counts or the hand sizes under test.
    g.caller=1;g.remaining=1
    assert g.phase==phase
    return g


@pytest.mark.parametrize('kind',KINDS)
@pytest.mark.parametrize('phase',['action','peek_own','peek_other','blind_swap','king_target','king_decide'])
def test_every_native_policy_nonforced_large_power(kind,phase):
    g=large_power(phase);obs=g.observation(0,False)
    assert len(obs.legal)>1 and len(obs.hands[0])==len(obs.hands[1])==12
    bot=policy(kind);action=bot.choose(obs)
    assert action in obs.legal
    g.step(action);conserve(g)
    if hasattr(bot,'last_transitions'):assert bot.last_transitions<=bot.transition_budget


@pytest.mark.parametrize('kind',KINDS)
def test_private_hidden_world_changes_cannot_change_choice(kind):
    g=large_power('blind_swap');h=g.clone()
    obs=g.observation(0,False)
    unknown=[t for t in h.values if t not in dict(obs.seen)]
    faces=[h.values[t] for t in unknown]
    random.Random(45).shuffle(faces)
    h.values.update(zip(unknown,faces))
    other=h.observation(0,False)
    assert obs==other and information_key(obs)==information_key(other)
    first,second=policy(kind),policy(kind)
    # Fix the work budget for determinism; wall-clock variation is not information.
    for agent in (first,second):
        if hasattr(agent,'time_budget'):agent.time_budget=30
    assert first.choose(obs)==second.choose(other)
    a=sample_world(obs,random.Random(19));b=sample_world(other,random.Random(19))
    assert a.values==b.values and a.deck==b.deck


def test_native_belief_counts_held_and_public_misses_once():
    g=snapping(arranged(draw='2S'));g.step(Action('snap',(2,3)))
    while g.phase=='snap':g.step(Action('snap'))
    g.step(Action('continue'));g.step(Action('draw'))
    obs=g.observation(g.decision_player,False);model=DecisionModel(obs)
    assert obs.held in model.cards
    assert Counter(model.pool)==Counter(unseen_cards(obs))
    assert len(model.pool)==54-len(obs.seen)
    assert sum(Counter(model.pool).values())==sum(t not in model.cards for h in obs.hands for t in h)+obs.deck_count


@pytest.mark.parametrize('count',range(2,7))
def test_fractional_multiplayer_win_objective(count):
    reward=win_credit(tuple(range(count)),0)
    assert reward==1/count and win_credit(tuple(range(count)),count)==0
    stats=ActionStats();stats.update(reward);stats.update(0)
    assert stats.mean==pytest.approx(1/count/2) and stats.ties==1


def test_large_root_has_bounded_work_and_honest_coverage():
    g=large_power('blind_swap')
    # Reachable post-penalty counts: 40 cards on table, 781 root candidates.
    for h in g.hands:h.extend(g.deck.pop() for _ in range(8))
    obs=g.observation(0,False);assert len(obs.legal)==781
    bot=RolloutAgent(seed=4,transition_budget=37,max_simulation_steps=17)
    assert bot.choose(obs) in obs.legal
    assert bot.last_transitions==37
    assert not bot.last_coverage['complete']
    assert bot.last_coverage['evaluated']<781
    assert sum(e.trials for e in bot.last_estimates)<=37
    assert all(e.win_credit==0 for e in bot.last_estimates if not e.trials)


def test_prior_considers_appended_high_slot_and_guesses_are_assessed():
    g=large_power('blind_swap')
    # Expose every hand card, then move highest own / lowest opponent to slot 11.
    for h in g.hands:
        for t in h:g.reveal(t)
    for q,fn in ((0,max),(1,min)):
        index=fn(range(12),key=lambda i:g.values[g.hands[q][i]].value)
        g.hands[q][11],g.hands[q][index]=g.hands[q][index],g.hands[q][11]
    model=DecisionModel(g.observation(0,False));scores=model.scores()
    assert scores[Action('swap',(0,11,1,11))]==max(scores.values())
    g=snapping(arranged(draw='2S'));obs=g.observation(0,False)
    model=DecisionModel(obs)
    assert model.snap_guess_gain(2)<0
    assert 2 in obs.snap_targets and Action('snap',(2,)) not in obs.legal


def semantic(g):
    return (g.phase,g.actor,g.decision_player,g.caller,g.remaining,
            tuple(tuple(g.values[t] for t in h) for h in g.hands),
            tuple(g.values[t] for t in g.discard),len(g.deck),
            tuple(tuple(g.values[t] if t in k else None for h in g.hands for t in h) for k in g.known))


@pytest.mark.parametrize('case',['mixed','recycle','partial','empty'])
def test_sampled_engine_parity_public_snap_compaction_and_exhaustion(case):
    g=snapping(arranged(own=('3C','4C','3D','6C'),draw='3S'))
    if case=='recycle':
        g.discard=g.deck+g.discard;g.deck=[]
    elif case in ('partial','empty'):
        n=1 if case=='partial' else 0
        g.hands[1].extend(g.deck[n:]);g.deck=g.deck[:n]
    else:
        # Leave one drawable card; its face follows from the other 53 cards.
        g.hands[1].extend(g.deck[1:]);g.deck=g.deck[:1]
    for h in g.hands:
        for t in h:g.reveal(t)
    for t in g.discard:g.reveal(t)
    sampled=sample_world(g.observation(0,False),random.Random(8))
    sampled.rng.setstate(g.rng.getstate())
    action=Action('snap',(0,1,2,3)) if case=='mixed' else Action('snap',(1,3))
    g.step(action);sampled.step(action)
    conserve(g);conserve(sampled)
    assert semantic(sampled)==semantic(g)
    assert sampled.last_snap==g.last_snap
    for p in range(2):
        for i in g.last_snap['penalty_positions']:
            assert sampled.observation(p,False).at(0,i) is None


@pytest.mark.parametrize('kind',('base','smart','bayesian','bayesian_v2','rollout','disruptive','timing_teacher'))
def test_retired_backend_types_are_explicit_and_never_reinterpreted(kind):
    from web.house_manager import HouseManager,BOT_TYPES
    from tests.visibility_support import Socket
    assert kind not in BOT_TYPES
    m=HouseManager(Socket());m.add_lobby_player('a','A','human')
    with pytest.raises(ValueError,match='retired'):
        m.add_lobby_player('b','B',kind)
    m.lobby_players['b']={'id':'b','name':'B','type':kind}
    with pytest.raises(ValueError,match='no bot was substituted'):
        m.start_game()
    assert m.game is None and not m.policies


from tests.visibility_support import server,table,errors

@pytest.mark.parametrize('kind',('base','smart','bayesian','bayesian_v2','rollout','disruptive','timing_teacher'))
def test_retired_identifiers_rejected_at_socket_boundary(server,monkeypatch,kind):
    room,alice,bob=table(server,monkeypatch)
    room.manager.game_active=False
    before=list(room.manager.lobby_players)
    response=alice.send('add_player',name='Retired',type=kind)
    assert errors(response) and 'retired' in errors(response)[0]['args'][0]['message']
    assert list(room.manager.lobby_players)==before


@pytest.mark.parametrize('style',('balanced','aggressive','cautious'))
def test_native_snap_sheds_known_zero_value_matches_but_keeps_red_kings(style):
    from custom_game.policies import HeuristicAgent
    g=snapping(arranged(own=('Joker','4C','5C','6C'),draw='Joker'))
    assert HeuristicAgent(style).choose(g.observation(0,False))==Action('snap',(0,))
    g=snapping(arranged(own=('KH','4C','5C','6C'),draw='KS'))
    assert HeuristicAgent(style).choose(g.observation(0,False))==Action('snap')
