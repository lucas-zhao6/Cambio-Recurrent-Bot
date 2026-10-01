"""Cheap rollout opponents. All decisions use the same frozen observation API."""
from custom_game.engine import Action
from custom_game.belief import unseen_cards


class HeuristicAgent:
    def __init__(self, style='balanced'):
        if style not in ('balanced', 'cautious', 'aggressive', 'disruptive'):
            raise ValueError(style)
        self.style = style

    def choose(self, obs):
        if len(obs.legal) == 1:
            return obs.legal[0]
        cards = obs.cards()
        pool = unseen_cards(obs)
        unknown_ev = sum(c.value for c in pool) / len(pool) if pool else 0
        p = obs.player
        values = [[cards[t].value if t in cards else unknown_ev for t in hand] for hand in obs.hands]
        totals = list(map(sum, values))
        opponents = [q for q in range(len(obs.names)) if q != p]
        best_opp = min(opponents, key=lambda q: totals[q])
        phase = obs.phase
        if phase == 'action':
            drawn = cards[obs.held]
            worst = max(range(len(values[p])), key=lambda i: values[p][i] + (0.6 if obs.hands[p][i] not in cards else 0))
            gain = values[p][worst] - drawn.value
            # Preserve useful powers instead of exchanging similar-value cards.
            power_credit = 0.0
            if drawn.power == 'peek_own' and any(t not in cards for t in obs.hands[p]):
                power_credit = 1.2
            elif drawn.power == 'blind_swap':
                gain_swap = max(values[p]) - min(values[best_opp], default=unknown_ev)
                power_credit = max(0, gain_swap * 1.5)
            elif drawn.power == 'king_target':
                power_credit = max(0.8, max(values[p]) - 4)
            if gain + (0.6 if obs.hands[p][worst] not in cards else 0) > power_credit:
                return Action('replace', (worst,))
            return Action('discard')
        if phase in ('peek_own', 'peek_other'):
            def benefit(a):
                q, i = a.args
                unknown = obs.hands[q][i] not in cards
                return (unknown, q == best_opp, values[q][i], -i)
            return max((a for a in obs.legal if a.kind != 'skip_power'), key=benefit)
        if phase == 'blind_swap':
            def gain(a):
                unchanged = min(totals[o] for o in opponents) - totals[p]
                if a.kind == 'skip_power':
                    return unchanged
                q, i, r, j = a.args
                if q == r:
                    return unchanged
                after = totals.copy()
                delta = values[r][j] - values[q][i]
                after[q] += delta
                after[r] -= delta
                # Minimize own total relative to the strongest opponent.
                return min(after[o] for o in opponents) - after[p]
            return max(obs.legal, key=gain)
        if phase == 'king_target':
            def benefit(a):
                i, q, j = a.args
                information = 1.0 if obs.hands[q][j] not in cards else 0
                return values[p][i] - values[q][j] + information + (0.3 if q == best_opp else 0)
            return max((a for a in obs.legal if a.kind != 'skip_power'), key=benefit)
        if phase == 'king_decide':
            own, q, j = obs.king_targets
            # Both selected cards have now been privately revealed in obs.
            return Action('confirm_swap') if values[q][j] < values[p][own] else Action('keep')
        if phase == 'snap':
            # Keep red kings: removing a negative-value card raises the hand total.
            matches = tuple(i for i in obs.legal[-1].args if cards[obs.hands[p][i]].value >= 0)
            return Action('snap', matches)
        if phase == 'call':
            margin = {'aggressive': -1.0, 'balanced': 2.5, 'disruptive': 3.5, 'cautious': 6.0}[self.style]
            unknown_count = sum(t not in cards for t in obs.hands[p])
            confidence = 0.5 * unknown_count if self.style != 'aggressive' else 0
            # Rollouts always terminate: late-game styles eventually call, still at a legal phase.
            call = totals[p] + margin + confidence < totals[best_opp] or obs.turn >= 60
            return Action('call' if call else 'continue')
        return obs.legal[0]
