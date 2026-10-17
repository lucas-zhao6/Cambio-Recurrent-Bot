"""Release contract for every non-neural policy under variable-hand house rules."""
from collections import Counter
import random
import pytest
from custom_game.engine import Game,Action,full_deck
from custom_game.policies import HeuristicAgent
from custom_game.legacy import LegacyAgent
from custom_game.rollout import POMCPAgent
from custom_game.rollout_baseline import RolloutAgent
from custom_game.belief import sample_world
from web.house_manager import BOT_TYPES,HouseManager
from tests.visibility_support import arranged,Socket,table,errors,server
from tests.test_snap_penalties import snapping,conserve

KINDS=('rollout','rollout_baseline','tree','balanced','aggressive','cautious','disruptive','base','smart','bayesian','bayesian_v2')

def policy(kind):
    # Use the actual production search budgets, without replacing any policy.
    if kind in ('rollout','rollout_baseline'):return RolloutAgent(seed=17)
    if kind=='tree':return POMCPAgent(seed=17)
    if kind in ('base','smart','bayesian','bayesian_v2'):return LegacyAgent(kind,seed=17)
    return HeuristicAgent(kind)

@pytest.mark.parametrize('kind',KINDS)
@pytest.mark.parametrize('players',range(2,7))
def test_complete_game_with_grown_own_and_opponent_hands(kind,players):
    g=Game(tuple(f'P{i}' for i in range(players)),seed=300+players,record=False)
    for p,size in [(0,5),(1,7)]:
        while len(g.hands[p])<size:g.hands[p].append(g.deck.pop())
    assert len(g.observation(0,False).hands[0])==5 and len(g.observation(0,False).hands[1])==7
    bots=[policy(kind)]+[HeuristicAgent('balanced') for _ in range(players-1)]
    for _ in range(2500):
        conserve(g)
        if g.phase=='over':break
        p=g.decision_player;obs=g.observation(p,False)
        a=bots[p].choose(obs)
        assert a in obs.legal
        if a.kind=='snap':
            assert all(obs.at(p,i) and obs.at(p,i).rank==obs.cards()[obs.discard[-1]].rank for i in a.args)
        g.step(a)
    else:pytest.fail(f'{kind}/{players} did not finish')
    assert g.winners() and len(g.scores())==players

@pytest.mark.parametrize('kind',KINDS)
def test_public_miss_memory_private_penalty_and_known_match_filter(kind):
    g=snapping(arranged(own=('3C','4C','2C','6C'),draw='2S'))
    old=g.hands[0].copy();g.step(Action('snap',(0,1)))
    assert len(g.hands[0])==6
    for p in range(2):
        obs=g.observation(p,False)
        assert {old[0],old[1]}<=set(dict(obs.seen))
        assert not set(g.hands[0][-2:])&set(dict(obs.seen))
        sampled=sample_world(obs,random.Random(11));conserve(sampled)
        assert sampled.observation(p,False).seen==obs.seen
        assert sampled.hands==g.hands and sampled.last_snap is None
    # Give the grown player a new genuine snap window; unknown guesses remain
    # human-legal but classical policies only choose remembered rank matches.
    g.phase='snap';g.decision_player=0;g.snap_queue=[0,1]
    obs=g.observation(0,False);choice=policy(kind).choose(obs)
    assert choice.kind=='snap' and set(choice.args)<={2}
    assert obs.snap_targets==tuple(range(6))
    g.step(choice);conserve(g)

@pytest.mark.parametrize('kind',KINDS)
def test_native_policy_handles_complete_drawable_exhaustion(kind):
    g=Game(seed=42,record=False)
    while g.deck:g.hands[1].append(g.deck.pop())
    obs=g.observation(0,False)
    assert len(obs.hands[1])==50
    action=policy(kind).choose(obs);assert action==Action('draw')
    g.step(action);assert g.phase=='over';conserve(g)


def test_opd_removed_from_catalog_and_rejected_without_substitution():
    assert set(BOT_TYPES)==set(KINDS)
    m=HouseManager(Socket());m.add_lobby_player('a','A','human')
    with pytest.raises(ValueError,match='temporarily unavailable'):m.add_lobby_player('b','OPD','distilled_student')
    assert len(m.lobby_players)==1
    # Defensive stale-seat guard before a round is replaced or rotation advances.
    m.lobby_players['b']={'id':'b','name':'OPD','type':'distilled_student'}
    with pytest.raises(ValueError,match='no bot was substituted'):m.start_game()
    assert m.game is None and not m.policies


def test_opd_stale_transport_selection_is_rejected(server,monkeypatch):
    room,alice,bob=table(server,monkeypatch)
    room.manager.game_active=False
    before=list(room.manager.lobby_players)
    response=alice.send('add_player',name='OPD',type='distilled_student')
    assert errors(response) and 'temporarily unavailable' in errors(response)[0]['args'][0]['message']
    assert list(room.manager.lobby_players)==before
    html=alice.http.get('/',base_url='https://cambio.lucas-zhao.com').get_data(as_text=True)
    assert 'value="distilled_student"' not in html
    assert 'value="rollout_baseline" selected' in html
