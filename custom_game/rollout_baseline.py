"""Flat belief-sampling Monte Carlo: every legal root move, same sampled worlds.

Continuation policies never see a sampled world's hidden state directly. Each
chooses from its own observation, including only its own sampled private peeks.
"""
from dataclasses import dataclass
import random
import time

from custom_game.belief import sample_world
from custom_game.policies import HeuristicAgent


@dataclass(frozen=True)
class Estimate:
    action: object
    win_credit: float
    wins: int
    draws: int
    losses: int
    trials: int


class RolloutAgent:
    def __init__(self, samples=36, seed=None, styles=('aggressive', 'cautious', 'disruptive')):
        if samples < len(styles) or not styles:
            raise ValueError('Use at least one sample per opponent style')
        self.samples = samples
        self.rng = random.Random(seed)
        self.styles = tuple(styles)
        self.last_estimates = ()
        self.last_seconds = 0.0

    def choose(self, obs):
        if obs.player != obs.decision_player or not obs.legal:
            raise ValueError('Agent can only act on its own decision')
        if len(obs.legal) == 1:
            self.last_estimates = ()
            return obs.legal[0]
        start = time.perf_counter()
        outcomes = {a: [0, 0, 0] for a in obs.legal}
        worlds = [sample_world(obs, self.rng) for _ in range(self.samples)]
        for sample_index, sampled in enumerate(worlds):
            policies = [HeuristicAgent('balanced' if p == obs.player else
                        self.styles[(sample_index + p) % len(self.styles)]) for p in range(len(obs.names))]
            for action in obs.legal:
                game = sampled.clone()
                game.step(action)
                for _ in range(1000):
                    if game.phase == 'over':
                        break
                    p = game.decision_player
                    # The only policy input is the observation, never `game`.
                    choice = policies[p].choose(game.observation(p, include_history=False))
                    game.step(choice)
                else:
                    raise RuntimeError('Rollout did not reach a terminal outcome')
                winners = game.winners()
                result = 0 if obs.player in winners and len(winners) == 1 else 1 if obs.player in winners else 2
                outcomes[action][result] += 1
        self.last_estimates = tuple(Estimate(a, (v[0] + 0.5*v[1]) / self.samples, *v, self.samples)
                                    for a, v in outcomes.items())
        best = max(e.win_credit for e in self.last_estimates)
        tied = [e.action for e in self.last_estimates if e.win_credit == best]
        preferred = HeuristicAgent().choose(obs)
        choice = preferred if preferred in tied else tied[0]
        self.last_seconds = time.perf_counter() - start
        return choice
