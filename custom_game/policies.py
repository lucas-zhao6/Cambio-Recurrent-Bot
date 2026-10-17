"""Native observation policies for variable hands and public snap penalties.

Every slot is valued by its current token, never by a fixed hand position. The
finite unseen multiset includes neither public faces nor the private held card.
"""
from custom_game.engine import Action
from custom_game.belief import unseen_cards

STYLES = ('balanced', 'cautious', 'aggressive', 'disruptive')


def win_credit(winners, player):
    return 1.0 / len(winners) if player in winners else 0.0


class DecisionModel:
    """One information set, shared by native strategies and search priors."""
    def __init__(self, obs):
        self.obs = obs
        self.cards = obs.cards()
        self.pool = unseen_cards(obs)
        self.ev = sum(c.value for c in self.pool) / len(self.pool) if self.pool else 0.0
        self.p = obs.player
        self.values = [[self.cards[t].value if t in self.cards else self.ev for t in h] for h in obs.hands]
        self.totals = list(map(sum, self.values))
        self.opponents = [q for q in range(len(obs.hands)) if q != self.p]
        self.best = min(self.opponents, key=lambda q: self.totals[q])

    def margin(self, totals):
        return min(totals[q] for q in self.opponents) - totals[self.p]

    def swap_gain(self, q, i, r, j):
        if q == r:
            return 0.0
        after = self.totals.copy()
        delta = self.values[r][j] - self.values[q][i]
        after[q] += delta
        after[r] -= delta
        return self.margin(after) - self.margin(self.totals)

    def snap_guess_gain(self, position):
        """Expected own-score reduction, including one unseen miss penalty.

        This is an assessment, not the game's legal domain. Search and shipped
        policies deliberately require a remembered match: a positive mean alone
        does not justify a miss's public information and extra-card risk.
        """
        obs = self.obs
        target = self.cards[obs.discard[-1]].rank
        token = obs.hands[self.p][position]
        possibilities = [self.cards[token]] if token in self.cards else self.pool
        if not possibilities:
            return 0.0
        # Without replacement: if the attempted unknown was a miss, it cannot
        # also be the penalty card. Known attempted cards are already excluded.
        total = sum(c.value for c in self.pool)
        gains = []
        for c in possibilities:
            if c.rank == target:
                gains.append(c.value)
            else:
                if obs.deck_count:
                    count = len(self.pool) - int(token not in self.cards)
                    penalty = (total - (c.value if token not in self.cards else 0)) / count if count else 0
                else:
                    recycled = [self.cards[t].value for t in obs.discard[:-1]]
                    penalty = sum(recycled) / len(recycled) if recycled else 0
                gains.append(-penalty)
        return sum(gains) / len(gains)

    def scores(self, style='balanced'):
        obs, p, cards, values = self.obs, self.p, self.cards, self.values
        phase = obs.phase
        scores = {}
        optionality = {}
        for a in obs.legal:
            score = 0.0
            if phase == 'draw':
                score = 0.0
            elif phase == 'action':
                drawn = cards[obs.held]
                if a.kind == 'replace':
                    i, = a.args
                    score = values[p][i] - drawn.value + (.6 if obs.hands[p][i] not in cards else 0)
                elif drawn.power == 'peek_own':
                    score = 1.2 if any(t not in cards for t in obs.hands[p]) else 0
                elif drawn.power == 'peek_other':
                    score = .6 if any(t not in cards for q in self.opponents for t in obs.hands[q]) else 0
                elif drawn.power == 'blind_swap':
                    # All cross-player pairs, including third-party interference.
                    score = max((self.swap_gain(q, i, r, j) for q, h in enumerate(obs.hands)
                                 for r in range(q + 1, len(obs.hands)) for i in range(len(h))
                                 for j in range(len(obs.hands[r]))), default=0) * .75
                elif drawn.power == 'king_target':
                    score = max(.8, max(values[p], default=0) - 4)
            elif phase in ('peek_own', 'peek_other'):
                if a.kind == 'peek':
                    q, i = a.args
                    if obs.hands[q][i] not in cards:
                        score = 1 + .2 * (q == self.best) + .01 * values[q][i]
            elif phase == 'blind_swap':
                if a.kind == 'swap':
                    score = self.swap_gain(*a.args)
            elif phase == 'king_target':
                if a.kind == 'king_peek':
                    i, q, j = a.args
                    # Private peek followed by an optional swap, never a forced
                    # trade of two unknown expectations. Include upside of info.
                    own_card, other_card = cards.get(obs.hands[p][i]), cards.get(obs.hands[q][j])
                    key = (own_card.value if own_card else None, other_card.value if other_card else None)
                    if key not in optionality:
                        own = [own_card.value] if own_card else [c.value for c in self.pool]
                        other = [other_card.value] if other_card else [c.value for c in self.pool]
                        if own_card is None and other_card is None:
                            optionality[key] = sum(max(0,x-y) for k,x in enumerate(own) for l,y in enumerate(other) if k != l) / max(1,len(own)*(len(other)-1))
                        else:
                            optionality[key] = sum(max(0,x-y) for x in own for y in other) / max(1,len(own)*len(other))
                    score = optionality[key]
                    score += .1 * (q == self.best)
            elif phase == 'king_decide':
                if a.kind == 'confirm_swap':
                    i, q, j = obs.king_targets
                    score = self.swap_gain(p, i, q, j)
            elif phase == 'snap':
                # At equal points, shedding zero-value cards helps reach an empty hand.
                score = sum(cards[obs.hands[p][i]].value for i in a.args) + .01 * len(a.args)
            elif phase == 'call':
                margins = {'aggressive':-1, 'balanced':2.5, 'disruptive':3.5, 'cautious':6}
                if a.kind == 'call':
                    score = self.margin(self.totals) - margins[style] - .5 * sum(t not in cards for t in obs.hands[p])
                    if obs.turn >= 60:
                        score = max(1,score)
            else:
                raise ValueError(f'Unsupported native policy phase: {phase}')
            scores[a] = score
        return scores


class HeuristicAgent:
    def __init__(self, style='balanced'):
        if style not in STYLES:
            raise ValueError(style)
        self.style = style

    def choose(self, obs):
        if obs.player != obs.decision_player or not obs.legal:
            raise ValueError('Agent can only act on its own decision')
        if len(obs.legal) == 1:
            return obs.legal[0]
        model = DecisionModel(obs)
        scores = model.scores(self.style)
        return max(obs.legal, key=scores.__getitem__)
