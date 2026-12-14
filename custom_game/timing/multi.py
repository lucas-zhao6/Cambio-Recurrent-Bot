"""Information-set rollouts on variable hands and multiplayer tables."""

from functools import lru_cache
import ctypes
import numpy as np
from . import general, weights
from .many_inputs import layout, observed, evidence
from .inputs import RANK, V, code


@lru_cache(1)
def load():
    d = weights.load("extended")
    for key in ("action", "call"):
        a = d[key]
        if a.dtype != np.float32 or a.ndim != 2 or a.shape[1] != 5 or len(a) == 0:
            raise ValueError("Invalid policy tree")
        internal = a[:, 0] >= 0
        if not (
            np.all(a[internal, 0] < 34)
            and np.all(a[internal, 2:4] < len(a))
            and np.all(a[internal, 2:4] > np.where(internal)[0][:, None])
        ):
            raise ValueError("Invalid policy tree index")
    fn = ctypes.CDLL(str(weights.ROOT / "roll.so")).evaluate
    fn.argtypes = [ctypes.c_int] * 7 + [ctypes.c_void_p] * 10
    fn.restype = ctypes.c_int
    return d, fn


def sample(o, rng, n):
    ts, who, masks, offset = layout(o)
    ids, prior = observed(o, ts)
    cards = np.tile(ids, (n, 1))
    counts = np.tile(prior.astype("i"), (n, 1))
    informed = np.flatnonzero((ids < 0) & (masks != 0)).tolist()
    fresh = np.flatnonzero((ids < 0) & (masks == 0)).tolist()
    rng.shuffle(informed)
    rng.shuffle(fresh)
    if informed:
        x = evidence(o, ts, who, masks, ids, informed)
        weights = load()[0]
        for i in range(0, 8, 2):
            x = x @ weights["rank" + str(i)].T + weights["rank" + str(i + 1)]
            if i < 6:
                np.maximum(x, 0, out=x)
        odds = np.exp(x[:, np.minimum(np.arange(15), 11)].clip(-7, 7))
        previous = o.discard if o.phase in ("action", "call") else o.discard[:-1]
        if previous:
            top = code(o.cards()[previous[-1]])
            match = (RANK[:15] == RANK[top]) & (V[:15] >= 0)
            for j, t in enumerate(informed):
                if masks[t] & (1 << who[t]):
                    odds[j, match] *= 0.04
    rows = np.arange(n)
    for j, t in enumerate(informed + fresh):
        probs = counts * odds[j] if j < len(informed) else counts
        mass = probs.cumsum(1)
        u = (rng.permutation(n) + rng.random(n)) / n
        chosen = (mass <= mass[:, -1:] * u[:, None]).sum(1)
        counts[rows, chosen] -= 1
        cards[:, t] = chosen
    assert counts.min() >= 0 and np.all(counts.sum(1) == o.deck_count)
    return cards, who, masks, offset, counts


def encode(b):
    return [
        {"skip": 0, "replace": 1, "peek": 2, "swap": 3, "king": 4, "call": -1}[b[0]],
        *b[1:],
        *([-1] * (3 - len(b))),
    ]


def roll(o, worlds, plans, rng, rem, face):
    c, who, k, _, count = worlds
    size = len(c)
    t, fn = load()
    moves = np.asarray([encode(b) for b in plans], dtype="i")
    streams = rng.bit_generator.random_raw(size)
    values = np.empty((len(plans), size, 2), "f")
    groups = np.empty((len(plans), size), np.uint64)
    arrays = [c, who, k, count, moves, streams, t["action"], t["call"], values, groups]
    if any(not a.flags.c_contiguous for a in arrays) or any(
        a.dtype != np.int32 for a in arrays[:5]
    ):
        raise ValueError("Unexpected rollout array layout")
    if (
        c.shape != (size, len(who))
        or who.shape != k.shape
        or count.shape != (size, 15)
        or moves.shape != (len(plans), 3)
    ):
        raise ValueError("Unexpected rollout dimensions")
    err = fn(
        len(o.hands),
        c.shape[1],
        o.turn,
        face,
        rem,
        size,
        len(plans),
        *(a.ctypes.data for a in arrays)
    )
    if err:
        raise ValueError(("invalid simulation input", err))
    return values, groups


def condition(q, key):
    # A single call decision for every set of indistinguishable outcomes.
    # Pool sparse reveals toward the marginal choice across particles.
    avg = q.mean(0, dtype="d")
    if np.all(key == key[0]):
        return avg.max()
    _, idx = np.unique(key, return_inverse=True)
    idx = idx.reshape(-1)
    delta = (q[:, 1] - q[:, 0]).astype("d")
    advantage = np.bincount(idx, weights=delta)
    return avg[0] + advantage[advantage + 10 * delta.mean() > 0].sum() / len(q)


def prior(o, worlds, options, face, rem, limit):
    c, who, k, _, counts = worlds
    c = c[:limit]
    n = len(o.hands)
    if o.phase == "call":
        return general.values(c, np.broadcast_to(k, c.shape), who, n, rem)
    values = []
    block = max(1, 5000 // len(c))
    for i in range(0, len(options), block):
        part = options[i : i + block]
        z = [general.after(c, k, who, b, face) for _, b in part]
        a, w = map(np.concatenate, zip(*z))
        values.append(general.values(a, w, who, n, rem).reshape(len(part), len(c), -1))
    return np.concatenate(values)


def reduce_options(o, worlds, options):
    # Ignore duplicate public choices for interchangeable unseen opening slots.
    # Never inspect any sampled rank to choose these representatives.
    ts, who, k, _ = layout(o)
    ids, _ = observed(o, ts)
    seen = set()
    keep = []
    for ix, (a, plan) in enumerate(options):
        key = (plan[0],) + tuple(
            (int(who[j]), int(ids[j]), int(k[j]), ts[j] if k[j] and ids[j] < 0 else 0)
            for j in plan[1:]
        )
        if key not in seen:
            keep.append(ix)
            seen.add(key)
    return keep
