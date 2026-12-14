import hashlib
from pathlib import Path

import numpy as np
import pytest

from custom_game.engine import Action, Game
from web.student_policy import BOT_TYPE, CHECKPOINT, CHECKPOINT_SHA256, StudentPolicy, StudentUnavailable, load_model
from web.production import PUBLIC_BOT_TYPES
from web.house_manager import BOT_TYPES
from tests.visibility_support import Client, arranged, errors, server


def test_live_lobby_and_widget_use_student_only_for_opd(server):
    page = Client(server).http.get("/").get_data(as_text=True)
    assert 'value="opd_student_v15" selected>OPD student · 5 stars' in page
    assert 'timing_teacher' not in page and 'Timing teacher' not in page
    embed = Path('web/static/embed/table.js').read_text()
    assert "type:'opd_student_v15'" in embed and 'timing_teacher' not in embed


def test_default_transport_and_shared_parameters(server, monkeypatch):
    player=Client(server)
    room=player.create()
    monkeypatch.setattr(room.manager, '_launch', lambda: None)
    assert BOT_TYPES[0]==PUBLIC_BOT_TYPES[0]==server.web_bot_default()==BOT_TYPE
    assert not errors(player.send('add_player',name='Default'))
    assert not errors(player.send('add_player',name='Explicit',type=BOT_TYPE))
    assert not errors(player.send('start_game'))
    a,b=room.manager.policies.values()
    assert isinstance(a,StudentPolicy) and isinstance(b,StudentPolicy)
    assert a.agent.network is b.agent.network
    assert not np.shares_memory(a.agent.h,b.agent.h)
    assert hashlib.sha256(CHECKPOINT.read_bytes()).hexdigest()==CHECKPOINT_SHA256
    assert not any(w.flags.writeable for w in a.agent.network.w.values())


@pytest.mark.parametrize('size',range(2,7))
def test_students_finish_variable_hand_deals(size):
    g=Game(tuple(map(str,range(size))),seed=151+size,record=False)
    for i in range(3): g.hands[0].append(g.deck.pop())
    bots=[StudentPolicy(i,size) for i in range(size)]
    for step in range(1500):
        if g.phase=='over': break
        p=g.decision_player
        o=g.observation(p,False)
        a=bots[p].choose(o)
        prev=bots[p].agent.h.copy()
        assert a in o.legal and bots[p].choose(o)==a
        assert np.array_equal(prev,bots[p].agent.h)
        g.step(a)
    assert g.phase=='over' and g.winners()


def test_reject_wrong_seat_and_bad_digest(monkeypatch):
    g=Game(seed=45)
    with pytest.raises(StudentUnavailable):StudentPolicy(1,2).choose(g.observation(0,False))
    with monkeypatch.context() as m:
        m.setattr('web.student_policy.CHECKPOINT_SHA256','bad')
        load_model.cache_clear()
        with pytest.raises(StudentUnavailable):load_model()
    assert load_model().width==256


def test_student_masks_swaps_in_the_same_hand(monkeypatch):
    game = arranged(draw='JS')
    game.step(Action('draw'))
    game.step(Action('discard'))
    obs = game.observation(0, False)
    scores = np.zeros(len(obs.legal), dtype=np.float32)
    scores[obs.legal.index(Action('swap', (0, 0, 0, 1)))] = 3
    scores[obs.legal.index(Action('swap', (0, 0, 1, 1)))] = 2
    policy = StudentPolicy(0, 2)
    monkeypatch.setattr(policy.agent.network, 'step', lambda x, a, h: (scores.copy(), h))
    assert policy.choose(obs) == Action('swap', (0, 0, 1, 1))


def test_late_call_overrides_continue_before_selection(monkeypatch):
    game = Game(seed=624, record=False)
    while game.phase != 'call':
        game.step(game.observation(game.decision_player, False).legal[0])
    policy = StudentPolicy(game.decision_player, 2)
    monkeypatch.setattr(policy.agent.network, 'step', lambda x, a, h: (np.array([1., -1.]), h))
    for turn, expected in [(59, 'continue'), (60, 'call'), (61, 'call')]:
        game.turn = turn
        obs = game.observation(game.decision_player, False)
        assert policy.choose(obs) == Action(expected)
        assert policy.choose(obs) == Action(expected)
