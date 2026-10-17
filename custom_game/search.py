"""Observation-guided progressive widening with terminal-only evidence.

Heuristic scores order admissions; they are never probabilities, pseudocounts or
rewards. Every third admission is uniform among remaining candidates, so no legal
policy candidate is permanently excluded. Widening grows with completed visits,
allowing already admitted actions to accumulate independent-world evidence.
"""
from dataclasses import dataclass
import math
import time
from custom_game.policies import DecisionModel


@dataclass
class ActionStats:
    visits: int = 0
    wins: int = 0
    ties: int = 0
    losses: int = 0
    credit: float = 0.0

    @property
    def mean(self):
        return self.credit / self.visits if self.visits else 0.0

    def update(self, reward):
        self.visits += 1
        self.wins += reward == 1.0
        self.ties += 0 < reward < 1
        self.losses += reward == 0.0
        self.credit += reward


class ProgressiveActions:
    def __init__(self, obs, rng):
        scores = DecisionModel(obs).scores()
        self.preferred = max(obs.legal, key=scores.__getitem__)
        ordered = list(obs.legal)
        rng.shuffle(ordered)  # No systematic low-slot preference among tied ranks.
        ordered.sort(key=scores.__getitem__, reverse=True)
        ordered.remove(self.preferred)
        self.remaining = [self.preferred] + ordered
        self.active = []
        self.rng = rng

    def select(self, stats, exploration=0.7):
        visits = sum(s.visits for s in stats.values())
        width = min(len(stats), 1 + math.isqrt(visits))
        while self.remaining and len(self.active) < width:
            index = self.rng.randrange(len(self.remaining)) if len(self.active) % 3 == 2 else 0
            self.active.append(self.remaining.pop(index))
        unvisited = [a for a in self.active if not stats[a].visits]
        if unvisited:
            return unvisited[0]
        scores = {a: stats[a].mean + exploration * math.sqrt(math.log(visits + 1) / stats[a].visits)
                  for a in self.active}
        best = max(scores.values())
        return self.rng.choice([a for a in self.active if scores[a] == best])

    def recommendation(self, stats):
        # Robust child: completed support first, observed fractional win credit
        # breaks visit ties. Unvisited actions can never win on heuristic rank.
        visited = [a for a,s in stats.items() if s.visits]
        if not visited:
            return self.preferred, 'no_completed_simulation'
        best = max((stats[a].visits, stats[a].mean) for a in visited)
        tied = [a for a in visited if (stats[a].visits,stats[a].mean) == best]
        return (self.preferred if self.preferred in tied else tied[0]), None


def deadline_after(seconds):
    if not isinstance(seconds, (int,float)) or isinstance(seconds,bool) or not math.isfinite(seconds) or seconds <= 0:
        raise ValueError('Time budget must be a finite positive number')
    return time.perf_counter() + seconds
