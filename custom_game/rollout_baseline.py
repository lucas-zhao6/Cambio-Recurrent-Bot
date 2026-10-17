"""Bounded flat Monte Carlo over native policy candidates, not all snap guesses.

Each round uses a common sampled world. Candidates are shuffled, with the native
prior first, so budget exhaustion never consistently favors low slot numbers.
Unfinished trajectories receive no invented reward. A bounded prior-weighted
estimate permits useful decisions even when complete root coverage is impossible.
"""
from dataclasses import dataclass
import math
import random
import time
from custom_game.belief import sample_world
from custom_game.policies import DecisionModel, HeuristicAgent, win_credit


@dataclass(frozen=True)
class Estimate:
    action: object
    win_credit: float
    wins: int
    draws: int
    losses: int
    trials: int


class RolloutAgent:
    def __init__(self, samples=36, seed=None, styles=('aggressive','cautious','disruptive'),
                 transition_budget=6000, max_simulation_steps=1000):
        if not styles or type(samples) is not int or samples < len(styles):
            raise ValueError('Use at least one sample per opponent style')
        if any(type(v) is not int or v < 1 for v in (transition_budget,max_simulation_steps)):
            raise ValueError('Search budgets must be positive integers')
        for style in styles: HeuristicAgent(style)
        self.samples, self.styles = samples, tuple(styles)
        self.transition_budget, self.max_simulation_steps = transition_budget, max_simulation_steps
        self.rng = random.Random(seed)
        self.last_estimates = ()
        self.last_seconds = 0.0
        self.last_transitions = self.last_truncated_simulations = 0
        self.last_coverage = {}

    def choose(self, obs):
        if obs.player != obs.decision_player or not obs.legal:
            raise ValueError('Agent can only act on its own decision')
        start = time.perf_counter()
        self.last_estimates = ()
        self.last_transitions = self.last_truncated_simulations = 0
        self.last_coverage = {'candidates':len(obs.legal),'evaluated':0,'complete':False}
        if len(obs.legal) == 1:
            self.last_seconds = time.perf_counter()-start
            return obs.legal[0]
        scores = DecisionModel(obs).scores()
        preferred = max(obs.legal,key=scores.__getitem__)
        # Native margin scores provide an explicit weak prior, never terminal
        # evidence. Four pseudotrials prevent one lucky simulation dominating.
        priors = {a:1/(1+math.exp(-max(-30,min(30,scores[a]/6)))) for a in obs.legal}
        outcomes = {a:[0.0,0,0,0,0] for a in obs.legal}
        order = list(obs.legal)
        self.rng.shuffle(order)
        order.remove(preferred); order.insert(0,preferred)
        for sample_index in range(self.samples):
            if self.last_transitions >= self.transition_budget: break
            sampled = sample_world(obs,self.rng)
            policies = [HeuristicAgent('balanced' if p == obs.player else self.styles[(sample_index+p)%len(self.styles)]) for p in range(len(obs.names))]
            # Rotate after each round so every candidate gets the same number of
            # opportunities before any gets another, up to the total budget.
            for action in order:
                if self.last_transitions >= self.transition_budget: break
                game = sampled.clone()
                choice, steps = action, 0
                while game.phase != 'over' and steps < self.max_simulation_steps and self.last_transitions < self.transition_budget:
                    game.step(choice)
                    self.last_transitions += 1; steps += 1
                    if game.phase != 'over':
                        p = game.decision_player
                        choice = policies[p].choose(game.observation(p,False))
                if game.phase != 'over':
                    self.last_truncated_simulations += 1
                    continue
                winners = game.winners()
                reward = win_credit(winners,obs.player)
                v = outcomes[action]
                v[0] += reward; v[1] += reward == 1; v[2] += 0 < reward < 1; v[3] += reward == 0; v[4] += 1
            order = order[1:] + order[:1]
        self.last_estimates = tuple(Estimate(a,v[0]/v[4] if v[4] else 0.0,*v[1:]) for a,v in outcomes.items())
        evaluated = sum(v[4]>0 for v in outcomes.values())
        self.last_coverage = {'candidates':len(order),'evaluated':evaluated,'complete':evaluated==len(order),
                             'transitions':self.last_transitions,'truncated':self.last_truncated_simulations,
                             'selection':'native_prior_plus_terminal_samples'}
        posterior = {a:(v[0]+4*priors[a])/(v[4]+4) for a,v in outcomes.items()}
        best = max(posterior.values())
        tied = [a for a in obs.legal if posterior[a]==best]
        self.last_seconds = time.perf_counter()-start
        return preferred if preferred in tied else tied[0]
