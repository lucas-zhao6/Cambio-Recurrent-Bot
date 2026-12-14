"""Timing teacher. Only the acting seat's filtered observation enters search."""

import secrets
import threading
import numpy as np
from custom_game.engine import Observation
from . import calibration, duel, general, multi, weights
from .inputs import code

BOT_TYPE = "timing_teacher"


def warm_up():
    duel.weights()
    general.parameters()
    multi.load()
    weights.load("timing")


class TimingTeacher:
    """One independent pair of random streams per seat and round."""

    def __init__(self, player, players, *, seed=None):
        if not 2 <= players <= 6 or not 0 <= player < players:
            raise ValueError("Timing teacher requires a valid seat")
        self.player = player
        self.players = players
        if seed is None:
            seed = secrets.randbits(64)
        self.rng = np.random.default_rng(seed)
        self.call_rng = np.random.default_rng(seed ^ 0xB9747E12)
        self._lock = threading.Lock()
        self._last = None
        self._choice = None

    def choose(self, o):
        if (
            not isinstance(o, Observation)
            or o.history
            or o.player != self.player
            or o.decision_player != self.player
            or len(o.hands) != self.players
            or not o.legal
        ):
            raise ValueError("Timing teacher needs its own active, filtered view")
        if len(o.legal) == 1:
            return o.legal[0]
        with self._lock:
            if o == self._last:
                return self._choice
            if o.phase == "snap":
                action = max(
                    o.legal, key=lambda a: sum(o.at(o.player, i).value + 0.001 for i in a.args)
                )
            elif o.phase == "king_decide":
                i, q, j = o.king_targets
                action = o.legal[int(o.at(o.player, i).value > o.at(q, j).value)]
            elif o.phase == "call" and o.turn >= 60:
                action = next(a for a in o.legal if a.kind == "call")
            else:
                scores = self._search(o)
                if (
                    o.phase == "call"
                    and len(scores) == 2
                    and abs(max(scores.values()) - min(scores.values())) <= 0.086
                ):
                    x = calibration.features(o, scores, self.call_rng)
                    advantage = float(calibration.score(x, weights.load("timing")))
                    center = float(
                        np.clip((x[0] + x[1]) / 2, abs(advantage) / 2, 1 - abs(advantage) / 2)
                    )
                    scores = {
                        a: center + (1 if a.kind == "call" else -1) * advantage / 2 for a in scores
                    }
                action = max(scores, key=scores.get)
            if action not in o.legal:
                raise ValueError("Invalid timing teacher decision")
            self._last, self._choice = o, action
            return action

    def _search(self, o):
        # Lock the same search budgets and mixing coefficients used for distillation.
        if general.ordinary(o):
            return duel.search(o, duel.sample(o, self.rng, 768), depth=0.85, branch=True)
        rem = o.remaining - 1 if o.caller is not None else -1
        count = 512 * (2 if o.phase == "call" else 1)
        worlds = multi.sample(o, self.rng, count)
        face = code(o.cards()[o.held if o.phase == "action" else o.discard[-1]])
        if o.phase == "call":
            margins = multi.prior(o, worlds, None, face, rem, min(count, 384)).mean(0)
            vals, _ = multi.roll(o, worlds, [("call",)], self.rng, rem, face)
            scores = (1 - 0.48) * margins + 0.48 * vals[0].mean(0)
            return {a: float(scores[int(a.kind == "call")]) for a in o.legal}
        opts = list(general.plans(o, worlds[3]))
        p = multi.prior(o, worlds, opts, face, rem, min(count, 128 if len(opts) > 30 else 224))
        base = p.mean(1).max(1)
        representatives = multi.reduce_options(o, worlds, opts)
        ix = sorted(representatives, key=lambda i: -base[i])
        if len(ix) > 10:
            # Keep at least one option per top-level action while deciding to discard.
            keep = ix[:10]
            if o.phase == "action":
                covered = {opts[j][0] for j in keep}
                for j in ix:
                    if opts[j][0] not in covered:
                        keep.append(j)
                        covered.add(opts[j][0])
            ix = keep
        rollout, keys = multi.roll(o, worlds, [opts[j][1] for j in ix], self.rng, rem, face)
        best = {}
        for j, i in enumerate(ix):
            a, b = opts[i]
            if rem == 0:
                value = float(rollout[j, :, 0].mean())
            else:
                measured = (
                    float(rollout[j, :, 0].mean())
                    if rem > 0
                    else multi.condition(rollout[j], keys[j])
                )
                value = (1 - 0.48) * float(base[i]) + 0.48 * measured
            best[a] = max(best.get(a, -1.0), value)
        assert best and all(a in o.legal and -0.00001 <= v <= 1.00001 for a, v in best.items())
        return best
