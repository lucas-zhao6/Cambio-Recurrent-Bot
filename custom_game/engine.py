"""House rules v1.5. Policies only receive frozen Observation objects.

Tokens identify publicly trackable card movements, never rank/suit or deck order.
Shuffling retires discarded tokens and assigns fresh opaque tokens to deck cards.
"""
from dataclasses import dataclass
from itertools import combinations
import random

RULES_VERSION = 'house-v1.5-public-snap-attempts'


@dataclass(frozen=True, slots=True)
class Card:
    rank: str
    suit: str

    @property
    def value(self):
        if self.rank == 'Joker':
            return 0
        if self.rank == 'A':
            return 1
        if self.rank == 'K' and self.suit in ('Hearts', 'Diamonds'):
            return -1
        return 10 if self.rank in ('J', 'Q', 'K') else int(self.rank)

    @property
    def power(self):
        if self.rank in ('7', '8'):
            return 'peek_own'
        if self.rank in ('9', '10'):
            return 'peek_other'
        if self.rank in ('J', 'Q'):
            return 'blind_swap'
        if self.rank == 'K' and self.suit in ('Clubs', 'Spades'):
            return 'king_target'
        return None

    def __str__(self):
        return 'Joker' if self.rank == 'Joker' else self.rank + self.suit[0]


def full_deck():
    return [Card(rank, suit) for suit in ('Hearts', 'Diamonds', 'Clubs', 'Spades')
            for rank in ('A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K')] + [Card('Joker', 'None')] * 2


@dataclass(frozen=True, slots=True)
class Action:
    kind: str
    args: tuple[int, ...] = ()


@dataclass(frozen=True, slots=True)
class Observation:
    player: int
    names: tuple[str, ...]
    hands: tuple[tuple[int, ...], ...]
    discard: tuple[int, ...]
    deck_count: int
    seen: tuple[tuple[int, Card], ...]
    # Public record of who has seen each token, NOT the values they saw.
    knowledge: tuple[frozenset[int], ...]
    phase: str
    actor: int
    decision_player: int
    held: int | None
    king_targets: tuple[int, ...]
    snap_queue: tuple[int, ...]
    caller: int | None
    remaining: int
    turn: int
    legal: tuple[Action, ...]
    history: tuple[str, ...]
    revision: int
    # Compact human action domain. `legal` keeps safe policy candidates; any
    # canonical subset of these owned slots is accepted by the snap validator.
    snap_targets: tuple[int, ...] = ()

    def cards(self):
        return dict(self.seen)

    def at(self, owner, position):
        return dict(self.seen).get(self.hands[owner][position])


def legal_actions(obs):
    """Policy candidates from public state and the deciding player's knowledge.

    Snap candidates include only remembered matches; snap_targets separately
    describes the full ownership-based domain, without enumerating its powerset.
    """
    p, phase = obs.decision_player, obs.phase
    if phase == 'over':
        return ()
    if phase == 'draw':
        return (Action('draw'),)
    if phase == 'action':
        return (Action('discard'),) + tuple(Action('replace', (i,)) for i in range(len(obs.hands[p])))
    if phase == 'peek_own':
        return (Action('skip_power'),) + tuple(Action('peek', (p, i)) for i in range(len(obs.hands[p])))
    if phase == 'peek_other':
        return (Action('skip_power'),) + tuple(Action('peek', (q, i)) for q, hand in enumerate(obs.hands) if q != p for i in range(len(hand)))
    if phase == 'blind_swap':
        slots = [(q, i) for q, hand in enumerate(obs.hands) for i in range(len(hand))]
        return (Action('skip_power'),) + tuple(Action('swap', a + b) for a, b in combinations(slots, 2))
    if phase == 'king_target':
        return (Action('skip_power'),) + tuple(Action('king_peek', (i, q, j)) for i in range(len(obs.hands[p]))
                     for q, hand in enumerate(obs.hands) if q != p for j in range(len(hand)))
    if phase == 'king_decide':
        return (Action('keep'), Action('confirm_swap'))
    if phase == 'snap':
        cards = obs.cards()
        rank = cards[obs.discard[-1]].rank
        matches = [i for i, token in enumerate(obs.hands[p]) if token in cards and cards[token].rank == rank]
        return tuple(Action('snap', subset) for size in range(len(matches) + 1) for subset in combinations(matches, size))
    if phase == 'call':
        return (Action('continue'), Action('call'))
    raise ValueError(f'Unknown phase: {phase}')


class Game:
    def __init__(self, names=('You', 'Rollout'), seed=None, deck=None, record=True):
        if not 2 <= len(names) <= 6:
            raise ValueError('Need 2–6 players')
        self.names = tuple(names)
        self.rng = random.Random(seed)
        cards = list(deck) if deck is not None else full_deck()
        if deck is None:
            self.rng.shuffle(cards)
        if len(cards) != 54 or sorted(map(str, cards)) != sorted(map(str, full_deck())):
            raise ValueError('Deck must contain exactly the standard 54 cards')
        self.values = dict(enumerate(cards))
        self.hands = [list(range(4*p, 4*p+4)) for p in range(len(names))]
        first = 4 * len(names)
        self.discard = []
        self.deck = list(reversed(range(first, 54)))
        self.known = [set(hand[:2]) for hand in self.hands]
        self.next_token = 54
        self.phase = 'draw'
        self.actor = self.decision_player = 0
        self.held = None
        self.king_targets = ()
        self.snap_queue = []
        self.caller = None
        self.remaining = 0
        self.turn = 1
        self.revision = 0
        self.public_revision = 0
        self.record = record
        self.events = []
        self.last_snap = None
        self.log(f'Dealt four cards each; bottom positions 0 and 1 are known. {RULES_VERSION}.')
        self.log('The discard pile starts empty.')

    def clone(self):
        other = object.__new__(Game)
        other.__dict__ = self.__dict__.copy()
        for key in ('deck', 'discard', 'snap_queue', 'events'):
            setattr(other, key, getattr(self, key).copy())
        other.hands = [h.copy() for h in self.hands]
        other.known = [k.copy() for k in self.known]
        other.values = self.values.copy()
        other.rng = random.Random()
        other.rng.setstate(self.rng.getstate())
        return other

    def log(self, public, private_player=None, private=None):
        if self.record:
            self.events.append((self.turn, public, private_player, private))

    def history(self, player):
        return tuple(f'Turn {turn} · {private if viewer == player else text}'
                     for turn, text, viewer, private in self.events
                     if not text.endswith(" passed the snap opportunity."))

    def observation(self, player, include_history=True):
        if not 0 <= player < len(self.names):
            raise ValueError('Invalid player')
        # Retired tokens are only historical; current token knowledge is sufficient
        # to constrain every still-trackable card, including moves between players.
        active = {t for h in self.hands for t in h} | set(self.discard)
        if self.held is not None:
            active.add(self.held)
        known = tuple(frozenset(k & active) for k in self.known)
        seen = tuple(sorted((t, self.values[t]) for t in known[player]))
        obs = Observation(player, self.names, tuple(map(tuple, self.hands)), tuple(self.discard), len(self.deck),
                          seen, known, self.phase, self.actor, self.decision_player, self.held,
                          self.king_targets, tuple(self.snap_queue), self.caller, self.remaining,
                          self.turn, (), self.history(player) if include_history else (), self.public_revision)
        # Never expose the deciding opponent's legal snap set to another observer.
        if player == self.decision_player:
            from dataclasses import replace
            obs = replace(obs, legal=legal_actions(obs), snap_targets=tuple(range(len(self.hands[player]))) if self.phase == 'snap' else ())
        elif self.phase == 'snap':
            from dataclasses import replace
            obs = replace(obs, phase='snap_window', decision_player=-1, snap_queue=())
        return obs

    def reveal(self, token, player=None):
        viewers = range(len(self.names)) if player is None else (player,)
        for p in viewers:
            self.known[p].add(token)

    def peek(self, viewer, owner, pos):
        token = self.hands[owner][pos]
        self.reveal(token, viewer)
        text = f'{self.names[viewer]} peeked at {self.names[owner]} (position {pos})'
        self.log(text + '.', viewer, text + f': {self.values[token]}.')

    def swap(self, p, i, q, j):
        self.hands[p][i], self.hands[q][j] = self.hands[q][j], self.hands[p][i]
        # Observers can follow a known card's public movement; no new faces shown.
        self.log(f'Swapped {self.names[p]} (position {i}) ↔ {self.names[q]} (position {j}).')

    def _take_card(self):
        if not self.deck:
            pool = [self.values[t] for t in self.discard[:-1]]
            self.discard = self.discard[-1:]
            self.rng.shuffle(pool)
            for card in pool:
                self.values[self.next_token] = card
                self.deck.append(self.next_token)
                self.next_token += 1
            if pool: self.log(f'Reshuffled {len(pool)} discards into the deck; the top discard stays.')
        if not self.deck:
            return None
        return self.deck.pop()

    def _draw(self):
        token = self._take_card()
        if token is None:
            self._finish_exhausted()
            return
        self.reveal(token, self.actor)
        self.held = token
        name = self.names[self.actor]
        self.log(f'{name} drew a hidden card.', self.actor, f'{name} drew {self.values[token]}.')
        self.phase = 'action'

    def step(self, action):
        obs = self.observation(self.decision_player, include_history=False)
        snap = (self.phase == 'snap' and action.kind == 'snap' and
                type(action.args) is tuple and all(type(i) is int for i in action.args) and
                tuple(sorted(set(action.args))) == action.args and
                all(0 <= i < len(self.hands[self.decision_player]) for i in action.args))
        if ((self.phase == 'snap' and action.kind == 'snap' and not snap) or
                (not snap and action not in obs.legal)):
            raise ValueError(f'Illegal action {action} during {self.phase}')
        self.revision += 1
        if action != Action('snap'):
            self.public_revision += 1
        p, name = self.decision_player, self.names[self.decision_player]
        kind, args = action.kind, action.args
        if kind == 'draw':
            self._draw()
        elif kind in ('discard', 'replace'):
            drawn = self.held
            self.held = None
            if kind == 'replace':
                pos = args[0]
                discarded = self.hands[p][pos]
                self.hands[p][pos] = drawn
                self.discard.append(discarded)
                self.reveal(discarded)
                self.log(f'{name} replaced position {pos}, discarding {self.values[discarded]} (no power).', p,
                         f'{name} put {self.values[drawn]} in position {pos}, discarding {self.values[discarded]} (no power).')
                self._start_snaps()
            else:
                self.discard.append(drawn)
                self.reveal(drawn)
                card = self.values[drawn]
                self.log(f'{name} discarded the drawn {card}.')
                if card.power:
                    self.phase = card.power
                    self.log(f'{card} offered {card.power.replace("_", " ")} to {name} (optional).')
                    if self.observation(p, False).legal == (Action('skip_power'),):
                        self.log('No legal power target; power ends.')
                        self._start_snaps()
                else:
                    self._start_snaps()
        elif kind == 'skip_power':
            self.log(f'{name} skipped the power of {self.values[self.discard[-1]]}.')
            self._start_snaps()
        elif kind == 'peek':
            self.peek(p, *args)
            self._start_snaps()
        elif kind == 'swap':
            self.swap(*args)
            self._start_snaps()
        elif kind == 'king_peek':
            own, owner, pos = args
            self.king_targets = args
            self.peek(p, p, own)
            self.peek(p, owner, pos)
            self.phase = 'king_decide'
        elif kind in ('keep', 'confirm_swap'):
            own, owner, pos = self.king_targets
            if kind == 'confirm_swap':
                self.swap(p, own, owner, pos)
            else:
                self.log(f'{name} declined the checked swap.')
            self.king_targets = ()
            self._start_snaps()
        elif kind == 'snap':
            rank = self.values[self.discard[-1]].rank
            correct = [i for i in args if self.values[self.hands[p][i]].rank == rank]
            wrong = [i for i in args if i not in correct]
            attempts = []
            for pos in args:
                token = self.hands[p][pos]
                card = self.values[token]
                self.reveal(token)  # Every attempted card is public, even a miss.
                success = pos in correct
                attempts.append({'position':pos, 'correct':success,
                                 'card':{'rank':card.rank, 'suit':card.suit},
                                 'return_position':None if success else pos-sum(i<pos for i in correct),
                                 'penalty_position':None})
                if success:
                    remaining = len(self.hands[p])-sum(i<=pos for i in correct)
                    self.log(f'{name} snapped {card} from position {pos}. '
                             f'{remaining} cards remain; higher positions shift down by one. No power.')
                else:
                    self.log(f'{name} missed a snap at position {pos}, revealing {card}; the card returns to hand.')
            result = {'id':self.public_revision, 'player':p, 'target_rank':rank,
                              'selected':list(args), 'correct':correct, 'wrong':wrong,
                              'attempts':attempts, 'penalty_positions':[], 'unserved_penalties':0}
            correct_tokens = [self.hands[p][pos] for pos in correct]
            for pos in sorted(correct, reverse=True):
                self.hands[p].pop(pos)
            self.discard.extend(correct_tokens)  # Same top card as sequential presentation.
            for index,pos in enumerate(wrong):
                token = self._take_card()
                if token is None:
                    result['unserved_penalties'] = len(wrong)-index
                    self._finish_exhausted()
                    break
                self.hands[p].append(token)
                penalty_pos = len(self.hands[p])-1
                result['penalty_positions'].append(penalty_pos)
                next(a for a in attempts if a['position']==pos)['penalty_position'] = penalty_pos
                self.log(f'{name} received a face-down penalty card at position {penalty_pos}.')
            if args: self.last_snap = result
            # Passing is private inaction, not a public table event.
            if self.phase != 'over': self._next_snap()
        elif kind in ('continue', 'call'):
            if kind == 'call':
                self._call(p)
            self._advance()

    def _call(self, p):
        self.caller = p
        self.remaining = len(self.names) - 1
        self.log(f'{self.names[p]} called CAMBIO. Every other player gets one final turn.')

    def _start_snaps(self):
        self.snap_queue = [(self.actor + i) % len(self.names) for i in range(len(self.names))]
        self._next_snap()

    def _next_snap(self):
        while self.snap_queue:
            self.decision_player = self.snap_queue.pop(0)
            self.phase = 'snap'
            if self.hands[self.decision_player]:
                return
        self.decision_player = self.actor
        if self.caller is None:
            self.phase = 'call'
        else:
            self._advance()

    def _advance(self):
        if self.caller is not None and self.actor != self.caller:
            self.remaining -= 1
            if self.remaining == 0:
                self.phase = 'over'
                scores = self.scores()
                for p, score in enumerate(scores):
                    self.log(f'Final hand for {self.names[p]}: {score} points.')
                self.log('Winners: ' + ', '.join(self.names[p] for p in self.winners()) + '.')
                return
        self.actor = (self.actor + 1) % len(self.names)
        self.decision_player = self.actor
        self.turn += 1
        self.phase = 'draw'
        if not self.hands[self.actor]:
            self.log(f'{self.names[self.actor]} has no cards at the start of their turn.')
            if self.caller is None:
                self._call(self.actor)
            self._advance()

    def _finish_exhausted(self):
        self.phase = 'over'
        self.log('No drawable cards remain; the round ends and current hands are scored.')
        for p, score in enumerate(self.scores()):
            self.log(f'Final hand for {self.names[p]}: {score} points.')
        self.log('Winners: ' + ', '.join(self.names[p] for p in self.winners()) + '.')

    def scores(self):
        if self.phase != 'over':
            raise ValueError('Scores are only revealed at game end')
        return tuple(sum(self.values[t].value for t in h) for h in self.hands)

    def winners(self):
        scores = self.scores()
        return tuple(i for i, score in enumerate(scores) if score == min(scores))
