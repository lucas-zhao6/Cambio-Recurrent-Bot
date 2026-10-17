"""Uniform hidden deals consistent with every still-trackable observation.

No true Game, private hand, deck order, or environment RNG enters this module.
This first version conditions on observed facts, not inferred opponent preferences.
"""
from collections import Counter
import random

from custom_game.engine import Game, full_deck


def unseen_cards(obs):
    remaining = Counter(full_deck())
    for _, card in obs.seen:
        remaining[card] -= 1
        if remaining[card] < 0:
            raise ValueError('Inconsistent observations: too many copies of a card')
    return list(remaining.elements())


def sample_world(obs, rng):
    active = [t for hand in obs.hands for t in hand] + list(obs.discard)
    if obs.held is not None:
        active.append(obs.held)
    if len(set(active)) != len(active):
        raise ValueError('A token cannot occupy two locations')
    seen = obs.cards()
    if not set(seen) <= set(active):
        raise ValueError('Seen tokens must still be trackable')
    remaining = unseen_cards(obs)
    unknown = [t for t in active if t not in seen]
    if len(remaining) != len(unknown) + obs.deck_count:
        raise ValueError('Observation does not conserve 54 cards')
    rng.shuffle(remaining)
    values = seen.copy()
    for token in unknown:
        values[token] = remaining.pop()
    next_token = max(active, default=-1) + 1
    deck = list(range(next_token, next_token + len(remaining)))
    values.update(zip(deck, remaining))
    game = object.__new__(Game)
    game.names = obs.names
    game.values = values
    game.hands = [list(hand) for hand in obs.hands]
    game.discard = list(obs.discard)
    game.deck = deck
    game.known = [set(tokens) for tokens in obs.knowledge]
    game.next_token = next_token + len(deck)
    game.phase = obs.phase
    game.actor = obs.actor
    game.decision_player = obs.decision_player
    game.held = obs.held
    game.king_targets = obs.king_targets
    game.snap_queue = list(obs.snap_queue)
    game.caller = obs.caller
    game.remaining = obs.remaining
    game.turn = obs.turn
    game.revision = obs.revision
    game.public_revision = obs.revision
    game.rng = random.Random(rng.getrandbits(64))
    game.last_snap = None  # No unsanitized source-game event enters a sampled world.
    game.record = False
    game.events = []
    return game
