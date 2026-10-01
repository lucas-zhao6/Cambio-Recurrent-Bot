"""Adapt original heuristics to house rules without giving them hidden state.

Trackers are rebuilt from the observation, so stale old bookkeeping is not reused.
Old draw/power execution methods are never called: the new engine owns the rules.
"""
import random
import threading
from types import SimpleNamespace

from agents import BaseAgent, SmartAgent, BayesianAgent, BayesianV2Agent
from game import Card as LegacyCard, Player
from custom_game.engine import Action
from custom_game.policies import HeuristicAgent

_LOCK = threading.Lock()


class LegacyAgent:
    def __init__(self, kind='bayesian_v2', seed=None):
        self.kind = kind
        self.rng = random.Random(seed)
        self.fallback = HeuristicAgent()

    def choose(self, obs):
        # Legacy policies use module-global randomness. Isolate it from other agents.
        with _LOCK:
            saved = random.getstate()
            random.setstate(self.rng.getstate())
            try:
                return self._choose(obs)
            finally:
                self.rng.setstate(random.getstate())
                random.setstate(saved)

    def _choose(self, obs):
        if len(obs.legal) == 1:
            return obs.legal[0]
        if obs.phase in ('snap', 'king_decide'):
            return self.fallback.choose(obs)
        classes = {'base': BaseAgent, 'smart': SmartAgent, 'bayesian': BayesianAgent, 'bayesian_v2': BayesianV2Agent}
        cls = classes[self.kind]
        p = obs.player
        agent = cls(name=obs.names[p], **({'preset': 'duel' if len(obs.names) == 2 else 'multi'} if self.kind == 'bayesian_v2' else {}))
        cards = {t: LegacyCard(c.rank, c.suit) for t,c in obs.seen}
        players = []
        for q, hand in enumerate(obs.hands):
            player = agent if q == p else Player(obs.names[q])
            # No true card is available for an unobserved position, including our own.
            player.hand = [cards.get(t) for t in hand]
            player.known = {i: cards[t] for i,t in enumerate(hand) if t in cards} if q == p else {}
            players.append(player)
        view = SimpleNamespace(players=players, discard=[cards[t] for t in obs.discard],
                               deck=SimpleNamespace(cards=[None]*obs.deck_count),
                               cambio_called=obs.caller is not None, final_round_active=obs.caller is not None)
        agent.opponent_known = {q: {i: cards[t] for i,t in enumerate(hand) if t in cards}
                                for q,hand in enumerate(obs.hands) if q != p}
        agent.opponent_hand_size = sum(len(h) for q,h in enumerate(obs.hands) if q != p)
        if hasattr(agent, 'tracker'):
            agent._ensure_initialized(view)
            agent.tracker.own_hand = {i: (cards[t].rank,cards[t].suit) if t in cards else None for i,t in enumerate(obs.hands[p])}
            for q, hand in enumerate(obs.hands):
                if q == p: continue
                name = obs.names[q]
                agent.tracker.opponent_hands[name] = {i: (cards[t].rank,cards[t].suit) if t in cards else None for i,t in enumerate(hand)}
                agent.tracker.opponent_hand_sizes[name] = len(hand)
                agent.tracker.opponent_self_knowledge[name] = {i for i,t in enumerate(hand) if t in obs.knowledge[q]}
        result = None
        if obs.phase == 'action':
            old = agent.choose_action(cards[obs.held])
            result = Action('replace',(old['position'],)) if old['type'] == 'swap' else Action('discard')
        elif obs.phase == 'call':
            result = Action('call' if agent.call_cambio() else 'continue')
        else:
            opponents = [pl for q,pl in enumerate(players) if q != p]
            old = agent.choose_power_action(cards[obs.discard[-1]], view, opponents)
            if not old:
                result = Action('skip_power')
            if old:
                kind = old['type']
                if kind == 'peek_own': result = Action('peek',(p,old['position']))
                elif kind == 'peek_opponent': result = Action('peek',(players.index(old['opponent']),old['position']))
                elif kind == 'king_swap': result = Action('king_peek',(old['my_position'],players.index(old['opponent']),old['opp_position']))
                elif kind in ('blind_swap','third_party_swap'):
                    a = (p,old['my_position']) if kind == 'blind_swap' else (players.index(old['opponent']),old['opp_position'])
                    b = (players.index(old['opponent']),old['opp_position']) if kind == 'blind_swap' else (players.index(old['player2']),old['position2'])
                    a,b = sorted((a,b))
                    result = Action('swap',a+b)
        return result if result in obs.legal else self.fallback.choose(obs)
