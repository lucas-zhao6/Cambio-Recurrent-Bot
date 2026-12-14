"""Posterior sampling and search for ordinary two-player hands."""

from functools import lru_cache
import numpy as np
from .inputs import code, RANK, PAD, V
from .info import extra, conditioning, summary, response_inputs
from . import weights as assets


@lru_cache(1)
def weights():
    f = assets.load("improved")
    return {n: [f[n + str(j)] for j in range(8)] for n in ("belief", "value", "reply")}


def power_plans(o, phase):
    p = o.player
    opts = [("none",)]
    if phase == "peek_own":
        opts += [("peek", i) for i in range(len(o.hands[p]))]
    if phase == "peek_other":
        opts += [("peek", 4 + i) for i in range(len(o.hands[1 - p]))]
    if phase in ("blind_swap", "king_target"):
        opts += [
            ("swap" if phase == "blind_swap" else "king", i, 4 + j)
            for i in range(len(o.hands[p]))
            for j in range(len(o.hands[1 - p]))
        ]
    return opts


def plans(o):
    p = o.player

    def slot(q, i):
        return (0 if q == p else 4) + i

    for a in o.legal:
        if a.kind == "discard":
            for b in power_plans(o, o.cards()[o.held].power):
                yield a, b
        elif a.kind == "replace":
            yield a, ("replace", a.args[0])
        elif a.kind == "peek":
            yield a, ("peek", slot(*a.args))
        elif a.kind == "swap":
            q, i, r, j = a.args
            if q != r:
                yield a, ("swap", slot(q, i), slot(r, j))
        elif a.kind == "king_peek":
            i, q, j = a.args
            yield a, ("king", i, slot(q, j))
        elif a.kind == "confirm_swap":
            i, q, j = o.king_targets
            yield a, ("swap", i, slot(q, j))
        elif a.kind in ("keep", "skip_power"):
            yield a, ("none",)
        else:
            raise ValueError(a)


def transition(cards, owner, other, plan, face):
    # Owner/other flags are relative to each card's current owner.
    c = cards.copy()
    own = np.broadcast_to(owner, c.shape).copy()
    opp = np.broadcast_to(other, c.shape).copy()
    mode = plan[0]
    top = face
    if mode == "replace":
        i = plan[1]
        top = c[:, i].copy()
        c[:, i] = face
        own[:, i] = True
        opp[:, i] = False
    elif mode == "peek":
        i = plan[1]
        (own if i < 4 else opp)[:, i] = True
    elif mode in ("swap", "king"):
        i, j = plan[1:]
        if mode == "king":
            own[:, i] = True
            opp[:, j] = True
            rows = V[c[:, i]] > V[c[:, j]]
        else:
            rows = slice(None)
        c[rows, i], c[rows, j] = c[rows, j].copy(), c[rows, i].copy()
        own[rows, i], own[rows, j], opp[rows, i], opp[rows, j] = (
            opp[rows, j].copy(),
            opp[rows, i].copy(),
            own[rows, j].copy(),
            own[rows, i].copy(),
        )
    elif mode != "none":
        raise ValueError(plan)
    # Both get a snap window. Only known nonnegative matches are shed.
    shed = (RANK[c] == np.asarray(RANK[top]).reshape(-1, 1)) & own & (V[c] >= 0)
    c[shed] = PAD
    own[shed] = False
    opp[shed] = False
    return c, own, opp


def predict(name, x):
    w = weights()[name]
    for i in range(0, 8, 2):
        x = x @ w[i].T + w[i + 1]
        if i < 6:
            np.maximum(x, 0, out=x)
    return x


def stratified(rng, n):
    return (rng.permutation(n) + rng.random(n)) / n


def sample(o, rng, n, strength=1.0):
    x, prior, ids, owner, other = extra(o)
    cards = np.tile(ids, (n, 1))
    given = np.full_like(cards, -1)
    counts = np.tile(prior, (n, 1))
    rows = np.arange(n)
    private = np.flatnonzero((ids < 0) & (owner | other)).tolist()
    fresh = np.flatnonzero((ids < 0) & ~(owner | other)).tolist()
    rng.shuffle(private)
    rng.shuffle(fresh)
    for j, i in enumerate(private + fresh):
        w = counts
        if j < len(private):
            m = n if j else 1
            a = np.concatenate([np.broadcast_to(x, (m, len(x))), conditioning(given[:m])], axis=1)
            pred = predict("belief", a).reshape(m, 8, 12)[:, i]
            w = counts * np.exp((strength * pred[:, np.minimum(11, np.arange(15))]).clip(-8, 8))
            # If the opponent knew a match, they already had a chance to shed it.
            # Keep small nonzero odds for a player who passed.
            discard = o.discard if o.phase in ("action", "call") else o.discard[:-1]
            if discard and i >= 4 and owner[i]:
                top = code(o.cards()[discard[-1]])
                w[:, (RANK[:15] == RANK[top]) & (V[:15] >= 0)] *= 0.03
        cumulative = w.cumsum(1)
        d = (cumulative <= stratified(rng, n)[:, None] * cumulative[:, -1:]).sum(1)
        cards[:, i] = d
        counts[rows, d] -= 1
        if j < len(private):
            given[:, i] = d
    assert counts.min() >= 0 and np.all(counts.sum(1) == o.deck_count)
    draw = None
    if o.deck_count:
        draw = (counts.cumsum(1) <= stratified(rng, n)[:, None] * o.deck_count).sum(1)
        assert np.all(counts[rows, draw] > 0)
    return cards, owner, other, draw


def score(c):
    margin = V[c[:, 4:]].sum(1) - V[c[:, :4]].sum(1)
    return (margin > 0).astype("f") + 0.5 * (margin == 0)


def values(c, k, w):
    return 1 / (1 + np.exp(-predict("value", summary(c, k, w)).clip(-20, 20)))


def flip_compact(c, k, w):
    # Reverse roles, then slide nonempty slots left preserving their public order.
    temp = np.concatenate([c[:, 4:], c[:, :4]], 1)
    order = (temp.reshape(-1, 2, 4) == PAD).argsort(axis=2, kind="stable")
    order[:, 0] += 4
    idx = order.reshape(-1, 8)
    return tuple(np.take_along_axis(a, idx, axis=1) for a in (c, k, w))


def responder(c, k, w, face, final):
    """Choose an action with responder-visible inputs only. Padded slots are illegal."""
    n = len(c)
    f = np.full(n, final, "f")
    raw = predict("reply", response_inputs(c, k, w, face, f))
    present = c != PAD
    allowed = np.empty_like(raw, dtype=bool)
    allowed[:, 0] = True
    allowed[:, 1:5] = present[:, :4]
    allowed[:, 5:9] = present[:, :4] & ((face == 8) | (face == 9))[:, None]
    allowed[:, 9:13] = present[:, 4:] & ((face == 10) | (face == 11))[:, None]
    allowed[:, 13:] = (
        (face >= 12)[:, None, None] & present[:, :4, None] & present[:, None, 4:]
    ).reshape(n, 16)
    raw[~allowed] = -np.inf
    return np.argmax(raw, axis=1)


def execute(c, k, w, face, choice):
    """Batched replacement, peeks, blind swaps, checked swaps and both snap windows."""
    c = c.copy()
    k = k.copy()
    w = w.copy()
    top = face.copy()
    u = np.flatnonzero((choice > 0) & (choice <= 4))
    a = choice[u] - 1
    top[u] = c[u, a]
    c[u, a] = face[u]
    k[u, a] = True
    w[u, a] = False
    u = np.flatnonzero((choice >= 5) & (choice <= 8))
    k[u, choice[u] - 5] = True
    u = np.flatnonzero((choice >= 9) & (choice <= 12))
    w[u, choice[u] - 5] = True
    u = np.flatnonzero(choice >= 13)
    a = (choice[u] - 13) // 4
    b = 4 + (choice[u] - 13) % 4
    check = face[u] == 14
    k[u[check], a[check]] = True
    w[u[check], b[check]] = True
    y = ~check | (V[c[u, a]] > V[c[u, b]])
    u, a, b = u[y], a[y], b[y]
    c[u, a], c[u, b] = c[u, b].copy(), c[u, a].copy()
    k[u, a], k[u, b], w[u, a], w[u, b] = (
        w[u, b].copy(),
        w[u, a].copy(),
        k[u, b].copy(),
        k[u, a].copy(),
    )
    shed = (RANK[c] == RANK[top, None]) & k & (V[c] >= 0)
    c[shed] = PAD
    k[shed] = False
    w[shed] = False
    return c, k, w


def continuation(c, k, w, draw, depth):
    base = values(c, k, w)[:, :2]
    done = (c[:, 4:] == PAD).all(1)
    if depth and draw is not None:
        d, a, b = flip_compact(c, k, w)
        n = len(c)
        x, y, z = [np.tile(t, (2, 1)) for t in (d, a, b)]
        face = np.tile(draw, 2)
        moves = responder(x, y, z, face, np.repeat([0.0, 1.0], n))
        x, y, z = execute(x, y, z, face, moves)
        # Continuing gives the opponent a decision after their reply. Calling
        # makes the opponent's reply terminal, so we score it exactly.
        q = np.stack([1 - values(x[:n], y[:n], z[:n])[:, 2], 1 - score(x[n:])], 1)
        base[~done] = (1 - depth) * base[~done] + depth * q[~done]
    if np.any(done):
        base[done, 1] = score(c[done])
    return base


def visible_keys(c, after, plan):
    # Group only by a face the actor will see and public removal positions.
    n = len(c)
    op = plan[0]
    key = np.zeros(n, dtype="i")
    if op in ("replace", "peek", "king"):
        key += c[:, plan[1]]
    if op == "king":
        key += 16 * c[:, plan[2]]
    for i in range(4, 8):
        key += (after[:, i] == PAD).astype("i") * (256 << (i - 4))
    return key


def value_of_options(q, key, shrink):
    # One call/continue choice per information set. Reduce small-cell optimism
    # by shrinking the call advantage toward the average across particles.
    diff = (q[:, 1] - q[:, 0]).astype("d")
    if key.min() == key.max():
        return float(q.mean(0).max())
    total = np.bincount(key, weights=diff)
    pref = total + shrink * diff.mean()
    return float(q[:, 0].mean() + (total * (pref > 0)).sum() / len(q))


def search(o, samples, depth=0.5, branch=True):
    c, own, other, draw = samples
    if o.phase == "call":
        v = continuation(
            c, np.broadcast_to(own, c.shape), np.broadcast_to(other, c.shape), draw, depth
        ).mean(0)
        return {a: float(v[int(a.kind == "call")]) for a in o.legal}
    face = code(o.cards()[o.held if o.phase == "action" else o.discard[-1]])
    opts = list(plans(o))
    result = {}
    for i in range(0, len(opts), 8):
        block = opts[i : i + 8]
        post = [transition(c, own, other, p, face) for _, p in block]
        cards, k, w = [np.concatenate(v, axis=0) for v in zip(*post)]
        if o.caller is not None:
            means = score(cards).reshape(len(block), -1).mean(1)
        else:
            future = np.tile(draw, len(block)) if draw is not None else None
            q = continuation(cards, k, w, future, depth).reshape(len(block), len(c), 2)
            if branch:
                means = [
                    value_of_options(q[j], visible_keys(c, post[j][0], p), 6.0)
                    for j, (_, p) in enumerate(block)
                ]
            else:
                means = q.mean(1).max(1)
        for (a, _), v in zip(block, means):
            result[a] = max(result.get(a, -1.0), float(v))
    return result
