"""Search allocation uses terminal evidence, independent worlds and two budgets."""
import random
import time
import pytest
from custom_game.search import ActionStats,ProgressiveActions
from custom_game.rollout_baseline import RolloutAgent
from custom_game.rollout import POMCPAgent
from tests.test_native_policy_architecture import large_power


def observation():
    g=large_power('blind_swap')
    for h in g.hands:h.extend(g.deck.pop() for _ in range(8))
    return g.observation(0,False)


def test_unvisited_prior_cannot_beat_observed_support():
    obs=observation();selector=ProgressiveActions(obs,random.Random(1))
    stats={a:ActionStats() for a in obs.legal}
    challenger=next(a for a in obs.legal if a!=selector.preferred)
    for _ in range(12):stats[challenger].update(1)
    assert selector.recommendation(stats)==(challenger,None)
    assert len([s for s in stats.values() if not s.visits])==780


def test_progressive_widening_revisits_and_eventually_reaches_every_candidate():
    obs=observation();selector=ProgressiveActions(obs,random.Random(1))
    stats={a:ActionStats() for a in obs.legal}
    for _ in range(100):stats[selector.select(stats)].update(.5)
    assert 5<len(selector.active)<20
    assert max(s.visits for s in stats.values())>=5
    # Widening is unbounded by candidate rank: enough evidence activates all.
    stats[selector.preferred].visits=len(stats)**2
    selector.select(stats)
    assert set(selector.active)==set(obs.legal)


@pytest.mark.parametrize('factory',(RolloutAgent,POMCPAgent))
def test_large_state_selection_uses_search_without_complete_root_coverage(factory):
    bot=factory(seed=1,time_budget=3)
    action=bot.choose(observation())
    es=bot.last_estimates
    count=lambda e:getattr(e,'trials',getattr(e,'visits',0))
    assert sum(count(e)>0 for e in es)<len(es)
    chosen=next(e for e in es if e.action==action)
    assert count(chosen)>1 and bot.last_fallback is None
    assert max(count(e) for e in es)>5
    assert bot.last_transitions<=6000


@pytest.mark.parametrize('module_name,factory',(('custom_game.rollout_baseline',RolloutAgent),('custom_game.rollout',POMCPAgent)))
def test_revisited_root_actions_receive_independent_worlds(monkeypatch,module_name,factory):
    import importlib
    module=importlib.import_module(module_name);original=module.sample_world
    worlds=[]
    def sample(obs,rng):
        game=original(obs,rng)
        worlds.append(tuple(game.values[t] for h in game.hands for t in h))
        return game
    monkeypatch.setattr(module,'sample_world',sample)
    bot=factory(seed=5,transition_budget=1200,time_budget=3)
    bot.choose(observation())
    assert len(worlds)>5 and len(set(worlds))>5
    count=lambda e:getattr(e,'trials',getattr(e,'visits',0))
    assert max(count(e) for e in bot.last_estimates)>1


@pytest.mark.parametrize('factory',(RolloutAgent,POMCPAgent))
def test_practical_deadline_stops_even_with_large_step_budget(monkeypatch,factory):
    from custom_game.engine import Game
    original=Game.step
    def slow_step(self,action):
        time.sleep(.006)
        return original(self,action)
    monkeypatch.setattr(Game,'step',slow_step)
    bot=factory(seed=4,transition_budget=100000,time_budget=.025)
    start=time.perf_counter();action=bot.choose(observation());elapsed=time.perf_counter()-start
    assert action in observation().legal
    assert bot.last_transitions<10 and elapsed<.20
    assert bot.last_seconds<.10


@pytest.mark.parametrize('factory',(RolloutAgent,POMCPAgent))
@pytest.mark.parametrize('seconds',(0,-1,float('nan'),float('inf'),True))
def test_invalid_deadline_rejected(factory,seconds):
    with pytest.raises(ValueError):factory(time_budget=seconds)
