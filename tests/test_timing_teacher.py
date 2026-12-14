"""Production contracts for the optional v1.5 timing teacher."""

from dataclasses import replace
from pathlib import Path

import pytest

from custom_game.engine import Action, Game
from custom_game.timing import BOT_TYPE, TimingTeacher, warm_up, weights
from tests.visibility_support import Client, errors, server
from web.student_policy import StudentPolicy


def test_lobby_offers_teacher_but_default_and_widget_stay_student(server, monkeypatch):
    client = Client(server)
    room = client.create()
    monkeypatch.setattr(room.manager, "_launch", lambda: None)
    page = client.http.get("/").get_data(as_text=True)
    assert '<option value="timing_teacher">Timing teacher · 5 stars</option>' in page
    assert '<option value="opd_student_v15" selected>' in page
    embed = Path("web/static/embed/table.js").read_text()
    assert "type:'opd_student_v15'" in embed and BOT_TYPE not in embed
    assert not errors(client.send("add_player", name="Robin"))
    assert not errors(client.send("add_player", name="Finch", type=BOT_TYPE))
    assert not errors(client.send("start_game"))
    assert isinstance(room.manager.policies[1], StudentPolicy)
    assert isinstance(room.manager.policies[2], TimingTeacher)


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
