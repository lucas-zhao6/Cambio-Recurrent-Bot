"""v1.5 duel inputs. The only runtime inputs are the acting seat's observation and sampled cards."""

import numpy as np
from custom_game.engine import full_deck


def code(c):
    if c.rank in ("J", "Q"):
        return 12 if c.rank == "J" else 13
    if c.rank == "K" and c.value == 10:
        return 14
    return c.value + 1


DECK = np.array([code(c) for c in full_deck()], np.int32)
V = np.array([*range(-1, 11), 10, 10, 10, 0], np.float32)
RANK = np.array([0, *range(1, 14), 0, 15], np.int32)
PAD = 15


def slots(obs):
    tokens = []
    for p in (obs.player, 1 - obs.player):
        tokens.extend(list(obs.hands[p]) + [-1] * (4 - len(obs.hands[p])))
    assert len(tokens) == 8
    cards = obs.cards()
    ids = [PAD if t == -1 else code(cards[t]) if t in cards else -1 for t in tokens]
    # For each card, have its owner and the other seat respectively seen it?
    owner = [int(t in obs.knowledge[obs.player ^ (i // 4)]) for i, t in enumerate(tokens)]
    other = [int(t in obs.knowledge[1 ^ (obs.player ^ (i // 4))]) for i, t in enumerate(tokens)]
    return tokens, ids, owner, other


def belief_input(obs):
    tokens, ids, owner, other = slots(obs)
    ctx = [
        min(obs.turn, 25) / 10,
        int(obs.caller is not None),
        int(obs.actor == obs.player),
        len(obs.hands[obs.player]) / 4,
        len(obs.hands[1 - obs.player]) / 4,
        len(obs.discard) / 14,
        int(obs.phase == "call"),
        int(obs.phase == "snap"),
    ]
    # No raw identifiers or seed features. Tokens distinguish opening cards, public
    # swaps, and how many turns a drawn card has been held.
    xs = []
    for i, t in enumerate(tokens):
        orig = t >= 0 and t < 8
        xs.extend(
            [
                int(t >= 0),
                owner[i],
                other[i],
                int(orig),
                int(orig and (t // 4) != (obs.player ^ (i // 4))),
                min(12, max(0, obs.turn - 1 - (t - 8))) / 10 if t >= 8 else 0.0,
                int(t == obs.turn + 6 and t >= 8),
                int(ids[i] >= 0 and t >= 0),
                (V[ids[i]] - 5) / 5 if ids[i] not in (-1, PAD) else 0.0,
            ]
        )
    return np.asarray(ctx + xs, np.float32)


def val_features(c, owner, other):
    # c is filled only with synthetic or sampled hands. First four slots are
    # the player considering the call, last four are the next player.
    v = V[c]
    flags = c != PAD
    rows = []
    for sl in (slice(0, 4), slice(4, 8)):
        know = owner[:, sl]
        seen = other[:, sl]
        x = v[:, sl]
        active = flags[:, sl]
        unknown = active & ~know
        tot = x.sum(1)
        exp = (x * know).sum(1) + unknown.sum(1) * 5.85
        rows.extend(
            [
                tot / 20,
                exp / 20,
                active.sum(1) / 4,
                unknown.sum(1) / 4,
                (know * x).max(1) / 10,
                (unknown * x).max(1) / 10,
                (seen * active).sum(1) / 4,
                (seen * x).sum(1) / 20,
                ((10 - x) * seen).max(1) / 10,
                ((10 - x) * know).max(1) / 10,
                (x == 10).sum(1) / 4,
                (active & (x <= 2)).sum(1) / 4,
            ]
        )
        sx = np.sort(np.where(active, x, 12), axis=1)
        rows.extend([sx[:, j] / 10 for j in range(4)])
    diff = rows[16] - rows[0]
    rows.extend([diff, diff * 4, rows[17] - rows[1], np.abs(diff), np.sign(diff)])
    return np.stack(rows, 1).astype(np.float32)
