"""Shallow POMCP-style root sampling with a shared action/observation tree.

Both search policies use the current engine and native observation policies.
POMCPAgent receives only Observation, rebuilds its tree each real decision, and
samples once per simulation. No policy or tree key receives a simulator state.
"""
from dataclasses import dataclass, field
from collections import Counter, defaultdict
import math
import random
import time

from custom_game.belief import sample_world
from custom_game.engine import Action, Observation
from custom_game.policies import HeuristicAgent, win_credit


def information_key(obs: Observation):
    """Canonical observable snapshot; opaque token numbers aren't information.

    Paths also retain every intervening public action and observable snapshot.
    This avoids merging histories that imply different opponent-style evidence.
    True deck order, unknown faces, simulator identity/RNG and private logs never
    enter this key. Public knowledge masks contain tokens, not opponents' faces.
    """
    active = [t for h in obs.hands for t in h] + list(obs.discard)
    if obs.held is not None:
        active.append(obs.held)
    ids = {t: i for i, t in enumerate(active)}
    return (obs.player, tuple(len(h) for h in obs.hands), len(obs.discard),
            obs.held is not None, obs.deck_count,
            tuple(sorted((ids[t], c.rank, c.suit) for t, c in obs.seen)),
            tuple(tuple(sorted(ids[t] for t in k)) for k in obs.knowledge),
            obs.phase, obs.actor, obs.decision_player, obs.king_targets,
            obs.snap_queue, obs.caller, obs.remaining, obs.turn, obs.legal)


def visible_transition(actor, action, obs):
    """A public move plus its visible card effects, without private scheduling.

    Intermediate control fields can depend on whether an opponent has a match.
    Record the next actual bot decision separately, after silent steps finish.
    """
    if actor != obs.player and action == Action('snap'):
        return None
    return (actor, action, information_key(obs)[:7])


def successor_key(parent, events, obs):
    return (parent, tuple(e for e in events if e is not None), information_key(obs))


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
        self.credit += reward
        self.ties += 0 < reward < 1
        self.losses += reward == 0.0


@dataclass
class DecisionNode:
    observation: Observation
    actions: dict = field(default_factory=dict)
    visits: int = 0

    @property
    def phase(self):
        return self.observation.phase


@dataclass(frozen=True)
class RootEstimate:
    action: Action
    visits: int
    mean: float
    wins: int
    ties: int
    losses: int


class SearchLimit(Exception):
    """An unfinished trajectory has no terminal reward and is never backed up."""


class POMCPAgent:
    def __init__(self, transition_budget=6000, max_depth=3, exploration=math.sqrt(2),
                 seed=None, styles=('aggressive', 'cautious', 'disruptive'),
                 max_simulation_steps=1000, rollout_turn_limit=60, horizon=None):
        if any(type(v) is not int or v < 1 for v in
               (transition_budget, max_depth, max_simulation_steps, rollout_turn_limit)):
            raise ValueError('Budget, depth and simulation/turn limits must be positive integers')
        if not math.isfinite(exploration) or exploration < 0 or not styles or rollout_turn_limit < 1:
            raise ValueError('Invalid exploration, styles or turn limit')
        for style in styles:
            HeuristicAgent(style)  # validate before starting a search
        if horizon not in (None, 'next_full_turn'):
            raise ValueError('Unknown horizon')
        self.horizon = horizon
        self.transition_budget = transition_budget
        self.max_depth = max_depth
        self.exploration = exploration
        self.max_simulation_steps = max_simulation_steps
        self.rollout_turn_limit = rollout_turn_limit
        self.styles = tuple(styles)
        self.rng = random.Random(seed)
        self.tree = {}
        self.last_estimates = ()
        self.last_seconds = 0.0
        self.last_transitions = 0
        self.last_completed_simulations = 0
        self.last_truncated_simulations = 0
        self.last_fallback = None

    def node_for(self, key, obs):
        # This interface deliberately accepts ONLY observable information.
        if key in self.tree:
            node = self.tree[key]
            if tuple(node.actions) != obs.legal:
                raise ValueError('Information-node legal actions disagree')
            return node, False
        node = DecisionNode(obs, {a: ActionStats() for a in obs.legal})
        self.tree[key] = node
        return node, True

    def select_action(self, node, obs):
        if tuple(node.actions) != obs.legal:
            raise ValueError('Cannot select using a different information set')
        unvisited = [a for a, s in node.actions.items() if not s.visits]
        if unvisited:
            return self.rng.choice(unvisited)
        scores = {a: s.mean + self.exploration * math.sqrt(math.log(node.visits) / s.visits)
                  for a, s in node.actions.items()}
        best = max(scores.values())
        return self.rng.choice([a for a in obs.legal if scores[a] == best])

    def _step(self, game, action):
        if self.last_transitions >= self.transition_budget or self._simulation_steps >= self.max_simulation_steps:
            raise SearchLimit()
        # Game.step validates legality too. Every engine transition is counted,
        # including forced draws, opponent moves, powers, snaps and final turns.
        game.step(action)
        self.last_transitions += 1
        self._simulation_steps += 1

    def _policy_action(self, policy, obs):
        if obs.phase == 'call' and obs.turn >= self.rollout_turn_limit:
            return Action('call')
        action = policy.choose(obs)
        if action not in obs.legal:
            raise ValueError("Native continuation policy returned an invalid action")
        return action

    def _rollout(self, game, policies):
        while game.phase != 'over':
            p = game.decision_player
            obs = game.observation(p, include_history=False)
            self._step(game, self._policy_action(policies[p], obs))

    def _simulate(self, game, root_player, root_key, policies):
        path = []
        key = root_key
        depth = 0
        searched_next_turn = finished_next_turn = False
        target_turn = game.turn + ((root_player - game.actor) % len(game.names) or len(game.names))
        while game.phase != 'over':
            assert game.decision_player == root_player
            obs = game.observation(root_player, include_history=False)
            self.depth_attempts[depth] += 1
            reason = ('next_full_turn' if self.horizon and game.turn > target_turn else
                      'depth_limit' if depth >= self.max_depth else None)
            if reason:
                self.rollout_fallbacks[reason] += 1
                self._run_tail(game, policies)
                break
            node, fresh = self.node_for(key, obs)
            if fresh:
                self.nodes_by_depth[depth] += 1
                self.rollout_fallbacks['new_node'] += 1
                self._run_tail(game, policies)
                break
            action = self.select_action(node, obs)
            path.append((node, action, depth))
            searched_next_turn |= obs.actor == root_player and obs.turn == target_turn
            self._step(game, action)
            events = [visible_transition(root_player, action, game.observation(root_player, False))]
            while game.phase != 'over' and game.decision_player != root_player:
                p = game.decision_player
                other_obs = game.observation(p, include_history=False)
                other_action = self._policy_action(policies[p], other_obs)
                self._step(game, other_action)
                events.append(visible_transition(p, other_action, game.observation(root_player, False)))
            finished_next_turn |= searched_next_turn and (game.turn > target_turn or game.phase == 'over')
            parent = key
            key = successor_key(key, events, game.observation(root_player, False))
            self.branch_keys[(depth, parent, action)].add(key)
            depth += 1
        self.next_turn_simulations += int(searched_next_turn)
        self.full_next_turn_simulations += int(finished_next_turn)
        winners = game.winners()
        reward = win_credit(winners, root_player)
        # Atomic backup: partial/truncated trajectories never get invented scores.
        for node, action, depth in path:
            self.depth_completed[depth] += 1
            node.visits += 1
            node.actions[action].update(reward)

    def _run_tail(self, game, policies):
        start = self.last_transitions
        try:
            self._rollout(game, policies)
        finally:
            self.rollout_transitions += self.last_transitions - start

    def diagnostics(self):
        return {
            'completed_simulations': self.last_completed_simulations,
            'next_turn_simulations': self.next_turn_simulations,
            'full_next_turn_simulations': self.full_next_turn_simulations,
            'nonroot_node_visit_histogram': dict(Counter(n.visits for n in list(self.tree.values())[1:])),
            'truncated_simulations': self.last_truncated_simulations,
            'visits_by_depth': dict(self.depth_completed),
            'attempts_by_depth': dict(self.depth_attempts),
            'nodes_by_depth': dict(self.nodes_by_depth),
            'observation_branches_by_depth': dict(Counter({d: sum(len(v) for (depth,_,_),v in self.branch_keys.items() if depth == d)
                                                          for d in {k[0] for k in self.branch_keys}})),
            'rollout_fallbacks': dict(self.rollout_fallbacks),
            'rollout_transitions': self.rollout_transitions,
            'root_fallback': self.last_fallback,
            'root_candidate_count': len(self.last_estimates),
            'root_candidates_evaluated': sum(e.visits > 0 for e in self.last_estimates),
            'transition_budget': self.transition_budget,
            'transitions': self.last_transitions,
            'root_actions': [dict(action=dict(kind=e.action.kind,args=list(e.action.args)),
                                  visits=e.visits,mean=e.mean,wins=e.wins,ties=e.ties,losses=e.losses)
                             for e in self.last_estimates],
        }

    def choose(self, obs):
        if obs.player != obs.decision_player or not obs.legal:
            raise ValueError('Agent can only act on its own decision')
        start = time.perf_counter()
        self.tree = {}
        self.depth_attempts = Counter()
        self.depth_completed = Counter()
        self.nodes_by_depth = Counter({0: 1})
        self.branch_keys = defaultdict(set)
        self.rollout_fallbacks = Counter()
        self.rollout_transitions = 0
        self.next_turn_simulations = self.full_next_turn_simulations = 0
        self.last_transitions = self.last_completed_simulations = self.last_truncated_simulations = 0
        self.last_fallback = None
        root_key = information_key(obs)
        root, _ = self.node_for(root_key, obs)
        preferred = HeuristicAgent().choose(obs)
        if len(obs.legal) > 1:
            simulation = 0
            while self.last_transitions < self.transition_budget:
                game = sample_world(obs, self.rng)
                policies = [HeuristicAgent('balanced' if p == obs.player else
                            self.styles[(simulation + p) % len(self.styles)]) for p in range(len(obs.names))]
                self._simulation_steps = 0
                try:
                    self._simulate(game, obs.player, root_key, policies)
                    self.last_completed_simulations += 1
                except SearchLimit:
                    self.last_truncated_simulations += 1
                simulation += 1
        self.last_estimates = tuple(RootEstimate(a, s.visits, s.mean, s.wins, s.ties, s.losses)
                                    for a, s in root.actions.items())
        if len(obs.legal) == 1:
            choice = obs.legal[0]
        elif any(s.visits == 0 for s in root.actions.values()):
            # A tiny budget cannot promise initial coverage of every action.
            # Be explicit, and use the native observation prior without inventing terminal evidence.
            self.last_fallback = 'insufficient_root_coverage'
            choice = preferred
        else:
            # Robust child: best supported first, mean return breaks visit ties.
            best = max((s.visits, s.mean) for s in root.actions.values())
            tied = [a for a, s in root.actions.items() if (s.visits, s.mean) == best]
            choice = preferred if preferred in tied else tied[0]
        self.last_seconds = time.perf_counter() - start
        return choice
