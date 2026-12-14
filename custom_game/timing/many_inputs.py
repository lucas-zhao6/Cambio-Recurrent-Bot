"""Ragged hands in cyclic seat order. Bit j means player j has seen this token."""

import numpy as np
from .inputs import code, DECK, V, PAD


def layout(o):
    p = o.player
    n = len(o.hands)
    ts = []
    who = []
    offsets = [None] * n
    for q in range(n):
        k = (p + q) % n
        offsets[k] = len(ts)
        ts.extend(o.hands[k])
        who.extend([q] * len(o.hands[k]))
    masks = [sum(1 << ((k - p) % n) for k, seen in enumerate(o.knowledge) if t in seen) for t in ts]
    return ts, np.asarray(who, dtype=np.int32), np.asarray(masks, dtype=np.int32), offsets


def observed(o, ts):
    cards = o.cards()
    ids = np.array([code(cards[t]) if t in cards else -1 for t in ts], dtype=np.int32)
    counts = np.bincount(DECK, minlength=15) - np.bincount(
        [code(c) for _, c in o.seen], minlength=15
    )
    assert counts.min() >= 0 and counts.sum() == o.deck_count + (ids < 0).sum()
    return ids, counts


def features_for_hidden(o, ts, who, masks, ids, index):
    n = len(o.hands)
    p = o.player
    newest = max(ts + list(o.discard) + ([o.held] if o.held is not None else []), default=0)
    data = []
    for j in index:
        q = int(who[j])
        k = (q + p) % n
        h = who == q
        t = ts[j]
        old = t < 4 * n
        knows = (masks & (1 << q)) != 0
        visible = h & (ids >= 0)
        vals = V[ids[visible]]
        data.append(
            [
                n / 6,
                q / n,
                q == 0,
                o.caller == k,
                o.caller is not None,
                o.actor == k,
                len(ts) / 24,
                len(o.hands[k]) / 4,
                len(o.hands[p]) / 4,
                o.deck_count / 54,
                min(30, o.turn) / 15,
                o.phase == "call",
                o.phase == "snap",
                old,
                old and t // 4 == k,
                old and t % 4 < 2,
                knows[j],
                int(masks[j]).bit_count() / n,
                min(16, max(0, newest - t)) / 10 if not old else 0,
                t == newest,
                np.sum(knows & h) / 4,
                np.sum(~knows & h) / 4,
                np.sum(visible) / 4,
                vals.sum() / 25,
                vals.max(initial=-1) / 10,
                np.sum(h & (np.asarray(ts) >= 4 * n)) / 4,
                (o.turn + n - q) % n / n,
                int(masks[j] != 0),
            ]
        )
    return np.asarray(data, "f")


def seat_matrix(who):
    return np.eye(6, dtype=np.float32)[who]


def value_features(cards, masks, who, n, remaining):
    """Only sampled or synthetic worlds may supply complete card values."""
    x = V[cards]
    active = (cards != PAD).astype("f")
    own = ((masks & (1 << who)) != 0).astype("f") * active
    public = ((masks & ~(1 << who)) != 0).astype("f") * active
    mine = ((masks & 1) != 0).astype("f") * active
    group = seat_matrix(who)
    length = active @ group
    total = x @ group
    known = own @ group
    estimate = (x * own) @ group + 5.8 * (length - known)
    on = np.arange(6) < n
    future = (np.arange(6) > 0) & (np.arange(6) <= remaining)
    opponents = total[:, 1:] + (~on[1:]) * np.float32(1000)
    gap = opponents.min(1) - total[:, 0]
    rivals = estimate[:, 1:] + (~on[1:]) * np.float32(1000)
    margin = rivals.min(1) - estimate[:, 0]
    out = np.empty((len(x), 6, 13), dtype="f")
    for i, v in enumerate(
        [
            on,
            future,
            length / 4,
            total / 25,
            known / 4,
            estimate / 25,
            public @ group / 4,
            (public * x) @ group / 25,
            mine @ group / 4,
            (mine * x) @ group / 25,
            ((x >= 8) * own) @ group / 4,
            ((x <= 2) * own) @ group / 4,
            (total - total[:, :1]) / 15,
        ]
    ):
        out[:, :, i] = v
    extra = np.stack(
        [
            gap / 4,
            margin / 6,
            np.sign(gap),
            np.abs(gap) / 10,
            (opponents < total[:, :1]).sum(1) / 5,
            (opponents == total[:, :1]).sum(1) / 5,
            np.full(len(x), n / 6),
            np.full(len(x), remaining / 5),
        ],
        1,
    )
    return np.concatenate([out.reshape(len(x), -1), extra], axis=1, dtype=np.float32)


def evidence(o, ts, who, masks, ids, index):
    base = features_for_hidden(o, ts, who, masks, ids, index)
    p = o.player
    n = len(o.hands)
    last = [code(o.cards()[t]) for t in o.discard[-5:]]
    face = code(o.cards()[o.held]) if o.held is not None else -1
    ctx = [
        float(o.phase == k)
        for k in ("action", "call", "peek_own", "peek_other", "blind_swap", "king_target")
    ]
    ctx += [o.remaining / 5, (face + 1) / 15, *[float(x + 1) / 15 for x in ([-1] * 5 + last)[-5:]]]
    rows = []
    for i in index:
        t = ts[i]
        q = (int(who[i]) + p) % n
        opening = t < 4 * n
        # Public token order only. A reshuffle starts new opaque identifiers.
        older = [k for k in o.discard if k > t and k >= 4 * n]
        rows.append(
            ctx
            + [
                len(older) / 12,
                int(not opening and (t - 4 * n) % n == q),
                int(t >= 54),
                sum(1 for j, k in enumerate(ts) if k > t and who[j] == who[i]) / 6,
                int(q == o.actor),
                int(bool(o.knowledge[q]) and t in o.knowledge[q]),
            ]
        )
    return np.concatenate([base, np.asarray(rows, dtype="f")], axis=1)
