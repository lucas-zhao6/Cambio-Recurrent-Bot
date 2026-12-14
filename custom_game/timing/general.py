"""Features and action plans for arbitrary seat counts and hand sizes."""

from functools import lru_cache
from itertools import combinations
import numpy as np
from .inputs import V, RANK, PAD
from .many_inputs import value_features, seat_matrix
from . import weights


@lru_cache(1)
def parameters():
    z = weights.load("many")
    return [z["value" + str(i)] for i in range(8)]


def network(x):
    w = parameters()
    for i in range(0, 8, 2):
        x = x @ w[i].T + w[i + 1]
        if i < 6:
            np.maximum(x, 0, out=x)
    return x


def power(o, offset, kind):
    yield ("skip",)
    p = o.player
    targets = [(q, offset[q] + i) for q, h in enumerate(o.hands) for i in range(len(h))]
    if kind in ("peek_own", "peek_other"):
        for q, j in targets:
            if (q == p) == (kind == "peek_own") and o.hands[q][j - offset[q]] not in o.knowledge[p]:
                yield ("peek", j)
    if kind == "blind_swap":
        for (q, i), (r, j) in combinations(targets, 2):
            if q != r:
                yield ("swap", i, j)
    if kind == "king_target":
        for i in range(len(o.hands[p])):
            for q, j in targets:
                if q != p:
                    yield ("king", i, j)


def plans(o, offset):
    for a in o.legal:
        args = a.args
        if a.kind == "discard":
            for b in power(o, offset, o.cards()[o.held].power):
                yield a, b
        elif a.kind == "replace":
            yield a, ("replace", args[0])
        elif a.kind == "peek":
            q, i = args
            yield a, ("peek", offset[q] + i)
        elif a.kind == "swap":
            q, i, r, j = args
            if q != r:
                yield a, ("swap", offset[q] + i, offset[r] + j)
        elif a.kind == "king_peek":
            i, q, j = args
            yield a, ("king", i, offset[q] + j)
        elif a.kind == "skip_power":
            yield a, ("skip",)
        else:
            raise ValueError(a)


def after(c, masks, who, plan, face):
    # Track the set of observers on the card as it travels between seats.
    c = c.copy()
    k = np.broadcast_to(masks, c.shape).copy()
    op = plan[0]
    top = face
    if op == "replace":
        j = plan[1]
        top = c[:, j].copy()
        c[:, j] = face
        k[:, j] = 1
    elif op == "peek":
        k[:, plan[1]] |= 1
    elif op in ("swap", "king"):
        i, j = plan[1:]
        if op == "king":
            k[:, i] |= 1
            k[:, j] |= 1
            change = V[c[:, i]] > V[c[:, j]]
        else:
            change = slice(None)
        c[change, i], c[change, j] = c[change, j].copy(), c[change, i].copy()
        k[change, i], k[change, j] = k[change, j].copy(), k[change, i].copy()
    elif op != "skip":
        raise ValueError(plan)
    shed = (RANK[c] == np.asarray(RANK[top]).reshape(-1, 1)) & ((k & (1 << who)) != 0) & (V[c] >= 0)
    c[shed] = PAD
    k[shed] = 0
    return c, k


def values(c, k, who, n, rem):
    if rem == 0:
        totals = (V[c] @ seat_matrix(who))[:, :n]
        win = totals == totals.min(axis=1, keepdims=True)
        return (win[:, :1] / win.sum(axis=1, keepdims=True)).astype("f")
    x = value_features(c, k, who, n, rem)
    logits = network(x)
    result = 1 / (1 + np.exp(-(logits[:, :2] if rem < 0 else logits[:, 2:3]).clip(-25, 25)))
    if rem > 0:
        future = (who > 0) & (who <= rem)
        finished = (c[:, future] == PAD).all(1)
        if np.any(finished):
            result[finished] = values(c[finished], k[finished], who, n, 0)
    return result


def ordinary(o):
    return len(o.hands) == 2 and max(map(len, o.hands)) <= 4
