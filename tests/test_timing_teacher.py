"""Offline checks for the v1.5 timing teacher."""

from dataclasses import replace

import pytest

from custom_game.engine import Action, Game
from custom_game.timing import TimingTeacher, warm_up, weights
from web.student_policy import StudentPolicy


pytestmark = pytest.mark.skipif(
    not (weights.ROOT / "roll.so").is_file(),
    reason="Compile the optional offline timing teacher to run its simulations",
)


def test_teacher_weights_and_seat_isolation():
    warm_up()
    for name in weights.DIGESTS:
        assert all(not x.flags.writeable for x in weights.load(name).values())
    g = Game(seed=3720, record=False)
    g.step(Action("draw"))
    o = g.observation(g.decision_player, False)
    agent = TimingTeacher(o.player, 2, seed=200)
    with pytest.raises(ValueError):
        agent.choose(replace(o, history=("history",)))
    with pytest.raises(ValueError):
        TimingTeacher(1 - o.player, 2).choose(o)
    with pytest.raises(ValueError):
        TimingTeacher(o.player, 3).choose(o)
    a = agent.choose(o)
    state = agent.rng.bit_generator.state
    assert agent.choose(o) == a and a in o.legal
    assert state == agent.rng.bit_generator.state


@pytest.mark.parametrize("size", range(2, 7))
@pytest.mark.parametrize("penalty", [False, True])
def test_teacher_and_student_finish_a_hand(size, penalty):
    g = Game(tuple(map(str, range(size))), seed=3700000000 + size * 10000, record=False)
    if penalty:
        g.step(Action("draw"))
        g.step(Action("discard"))
        if g.phase != "snap":
            g.step(Action("skip_power"))
        while g.phase == "snap":
            p = g.decision_player
            o = g.observation(p, False)
            unknown = tuple(i for i in o.snap_targets if o.at(p, i) is None)
            g.step(Action("snap", unknown))
        assert max(map(len, g.hands)) > 4
    agents = [TimingTeacher(0, size, seed=3700000000 + size * 10000)]
    agents.extend(StudentPolicy(p, size) for p in range(1, size))
    for _ in range(2000):
        if g.phase == "over":
            break
        p = g.decision_player
        o = g.observation(p, False)
        a = agents[p].choose(o)
        assert a in o.legal
        g.step(a)
    assert g.phase == "over" and len(g.scores()) == size
