"""Estimate when to call Cambio on close decisions."""

import numpy as np
from .inputs import code, V
from . import general, multi


def features(o, scores, rng):
    # The whole feature calculation takes only an active private observation,
    # baseline estimates and an independent sampler. No actual hidden ranks.
    assert o.phase == "call" and o.decision_player == o.player and not o.history
    n = len(o.hands)
    values = {a.kind: v for a, v in scores.items()}
    future = values["continue"]
    immediate = values["call"]
    w = multi.sample(o, rng, 1024)
    sims, _ = multi.roll(o, w, [("call",)], rng, -1, code(o.cards()[o.discard[-1]]))
    u, v = sims[0].astype("d").T
    gap = v - u
    cards, who, known, _, _ = w
    val = V[cards]
    totals = val @ general.seat_matrix(who)
    margin = totals[:, 1:n].min(1) - totals[:, 0]
    p = o.player
    mine = o.hands[p]
    own = [o.at(p, i).value for i, t in enumerate(mine) if t in o.knowledge[p]]
    other = [q for q in range(n) if q != p]
    informed = [sum(t in o.knowledge[q] for t in o.hands[q]) for q in other]
    lengths = [len(o.hands[q]) for q in other]
    unknown = len(mine) - len(own)
    exposed = sum(t in o.knowledge[q] for t in mine for q in other)
    x = [
        future,
        immediate,
        immediate - future,
        u.mean(),
        v.mean(),
        gap.mean(),
        (gap > 0).mean(),
        (gap < 0).mean(),
        (margin > 0).mean(),
        (margin == 0).mean(),
        np.clip(margin.mean() / 12, -2, 2),
        margin.std() / 8,
        totals[:, 0].mean() / 20,
        len(mine) / 5,
        unknown / 4,
        unknown == 0,
        max(own, default=0) / 10,
        sum(own) / 20,
        sum(t <= 1 for t in own) / 3,
        exposed / (n - 1) / 4,
        min(lengths) / 5,
        min(np.subtract(lengths, informed)) / 4,
        np.mean(informed) / 4,
        min(1, o.turn / 16),
        n / 6,
        any(len(h) > 4 for h in o.hands),
        general.ordinary(o),
        n == 2,
        n == 3,
        min(lengths) == 0,
        len(mine) == 0,
    ]
    return np.asarray(x, dtype="d")


def design(x):
    # Partial pooling across sizes and separate coefficients for ordinary duels.
    z = x[
        ...,
        [
            0,
            1,
            2,
            3,
            4,
            5,
            6,
            7,
            8,
            9,
            10,
            11,
            12,
            13,
            14,
            15,
            16,
            17,
            18,
            19,
            20,
            21,
            22,
            23,
            24,
            25,
            26,
            27,
            28,
            29,
            30,
        ],
    ]
    a = x[..., [2, 5, 8, 14, 15, 16, 17, 21, 23]]
    return np.concatenate(
        [
            z,
            a * x[..., 26:27],
            a * x[..., 25:26],
            a * x[..., 24:25],
            a * x[..., 28:29],
            x[..., 2:3] * abs(x[..., 2:3]),
            x[..., 5:6] * abs(x[..., 5:6]),
            x[..., 1:2] * x[..., 1:2],
        ],
        axis=-1,
    )


def score(x, theta):
    v = (design(x) - theta["center"]) / theta["scale"]
    raw = v @ theta["weight"] + theta["bias"]
    # Correct a bounded amount near the decision boundary.
    return x[..., 2] + np.clip(raw, -0.085, 0.085) * 0.8
