"""Private-view features for the second-generation duel teacher."""

import numpy as np
from .inputs import slots, code, belief_input, DECK, V, RANK, PAD, val_features


def extra(o):
    ts, ids, own, opp = slots(o)
    trash = [code(o.cards()[k]) for k in o.discard]
    val = [float(V[j]) for j in trash]
    x = list(belief_input(o))
    x.extend([(t + 1) / 11 for t in ([-1.0] * 6 + val)[-6:]])
    x.extend([(v + 1) / 15 for v in ([-1] * 6 + trash)[-6:]])
    x.extend(
        [
            float(o.phase == k)
            for k in [
                "action",
                "blind_swap",
                "king_decide",
                "king_target",
                "peek_own",
                "peek_other",
            ]
        ]
    )
    x.extend([o.deck_count / 54, o.player == 0, o.caller == 1 - o.player])
    # Record the public value dropped when a face-down card entered a hand.
    for i, t in enumerate(ts):
        opening = 0 <= t < 8
        ages = [v for v in o.discard if v >= 8 and t >= 8 and v > t]
        j = t - 8
        newest = trash[j] if 0 <= j < len(trash) else -1
        x.extend(
            [
                int(opening and t % 4 < 2),
                int(t >= 8 and (t - 8) % 2 != (o.player ^ (i // 4))),
                len(ages) / 10,
                (newest + 1) / 15,
                (V[newest] + 1) / 11 if newest >= 0 else 0.0,
            ]
        )
    counts = np.bincount(DECK, minlength=15) - np.bincount(
        [code(c) for _, c in o.seen], minlength=15
    )
    assert min(counts) >= 0 and counts.sum() == o.deck_count + ids.count(-1)
    return np.array(x, "f"), counts, np.array(ids), np.array(own, bool), np.array(opp, bool)


def conditioning(ids):
    known = (ids >= 0) & (ids != PAD)
    v = V[np.maximum(ids, 0)] * known
    return (
        np.stack([known, v / 10, known & (v <= 2), known & (v >= 8)], 2)
        .reshape(len(v), -1)
        .astype("f")
    )


def summary(c, own, other):
    base = val_features(c, own, other)
    extra = []
    for side in (slice(0, 4), slice(4, 8)):
        k = own[:, side]
        cards = c[:, side]
        v = V[cards]
        hidden = (~k) & (cards != PAD)
        others = other[:, side]
        for mask in (k, hidden, others, hidden & others):
            z = v * mask
            extra.extend(
                [z.sum(1) / 25, z.max(1) / 10, (z * z).sum(1) / 200, (mask & (v <= 2)).sum(1) / 4]
            )
        # A repeated rank can be shed after replacing a matching card.
        dup = ((RANK[cards][:, :, None] == RANK[cards][:, None, :]) & k[:, None, :]).sum(2) > 1
        extra.extend([(dup * k * v).max(1) / 10, ((v < 0) & k).sum(1)])
    return np.concatenate([base, np.stack(extra, 1)], axis=1, dtype=np.float32)


def response_inputs(c, k, w, face, final):
    """Cards in responder-first order. Mask every value the responder hasn't seen."""
    visible = np.concatenate((k[:, :4], w[:, 4:]), 1)
    active = c != PAD
    face = np.asarray(face)
    x = V[c]
    mean = np.where(visible, x, 5.8) * active
    v = V[face]
    feats = [
        active,
        k,
        w,
        visible,
        mean / 10,
        visible & (x <= 2),
        visible & (x >= 8),
        (mean - v[:, None] * active) / 10,
        (RANK[c] == RANK[face][:, None]) & visible,
    ]
    total = mean.reshape(-1, 2, 4).sum(2)
    more = np.stack(
        [v / 10, total[:, 0] / 25, total[:, 1] / 25, (total[:, 0] - total[:, 1]) / 10, final], 1
    )
    return np.concatenate([*feats, more, np.eye(15, dtype="f")[face]], axis=1, dtype="f")
