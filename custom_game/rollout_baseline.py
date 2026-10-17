"""Belief-sampled root bandit with progressive widening and bounded latency.

Each trial draws an independent hidden world and records only a completed game's
fractional win credit. Native scores guide admission, never fabricate evidence.
"""
from dataclasses import dataclass
import random
import time
from custom_game.belief import sample_world
from custom_game.policies import HeuristicAgent, win_credit
from custom_game.search import ActionStats, ProgressiveActions, deadline_after


@dataclass(frozen=True)
class Estimate:
    action: object
    win_credit: float
    wins: int
    draws: int
    losses: int
    trials: int


class RolloutAgent:
    def __init__(self, seed=None, styles=('aggressive','cautious','disruptive'),
                 transition_budget=6000, max_simulation_steps=1000, time_budget=1.0):
        if not styles or any(type(v) is not int or v < 1 for v in (transition_budget,max_simulation_steps)):
            raise ValueError('Positive budgets and opponent styles are required')
        for style in styles: HeuristicAgent(style)
        deadline_after(time_budget)
        self.styles, self.rng = tuple(styles), random.Random(seed)
        self.transition_budget, self.max_simulation_steps = transition_budget, max_simulation_steps
        self.time_budget = time_budget
        self.last_estimates = ()
        self.last_seconds = 0.0
        self.last_transitions = self.last_truncated_simulations = 0
        self.last_coverage = {}
        self.last_fallback = None

    def choose(self, obs):
        if obs.player != obs.decision_player or not obs.legal:
            raise ValueError('Agent can only act on its own decision')
        start = time.perf_counter()
        deadline = deadline_after(self.time_budget)
        self.last_estimates = ()
        self.last_transitions = self.last_truncated_simulations = 0
        self.last_fallback = None
        self.last_coverage = {'candidates':len(obs.legal),'evaluated':0,'complete':False}
        if len(obs.legal) == 1:
            self.last_seconds = time.perf_counter()-start
            return obs.legal[0]
        selector = ProgressiveActions(obs,self.rng)
        outcomes = {a:ActionStats() for a in obs.legal}
        trial = 0
        while self.last_transitions < self.transition_budget and time.perf_counter() < deadline:
            action = selector.select(outcomes)
            game = sample_world(obs,self.rng)
            policies = [HeuristicAgent('balanced' if p == obs.player else self.styles[(trial+p)%len(self.styles)]) for p in range(len(obs.names))]
            choice, steps = action, 0
            while game.phase != 'over' and steps < self.max_simulation_steps and self.last_transitions < self.transition_budget and time.perf_counter() < deadline:
                game.step(choice)
                self.last_transitions += 1; steps += 1
                if game.phase != 'over':
                    p = game.decision_player
                    choice = policies[p].choose(game.observation(p,False))
            trial += 1
            if game.phase != 'over':
                self.last_truncated_simulations += 1
                continue
            outcomes[action].update(win_credit(game.winners(),obs.player))
        self.last_estimates = tuple(Estimate(a,s.mean,s.wins,s.ties,s.losses,s.visits) for a,s in outcomes.items())
        choice,self.last_fallback = selector.recommendation(outcomes)
        evaluated = sum(s.visits>0 for s in outcomes.values())
        self.last_coverage = {'candidates':len(outcomes),'evaluated':evaluated,'complete':evaluated==len(outcomes),
                             'transitions':self.last_transitions,'truncated':self.last_truncated_simulations,
                             'completed':sum(s.visits for s in outcomes.values()),
                             'chosen_trials':outcomes[choice].visits,'chosen_mean':outcomes[choice].mean,
                             'selection':'robust_child_terminal_evidence','fallback':self.last_fallback,
                             'stop':'time_budget' if time.perf_counter()>=deadline else 'transition_budget'}
        self.last_seconds = time.perf_counter()-start
        return choice
