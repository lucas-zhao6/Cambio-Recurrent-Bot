"""Browser bridge for house rules. Bots get immutable observations only."""
from collections import OrderedDict
from copy import deepcopy
import threading
import logging
import uuid

from custom_game.engine import Action, Game
from custom_game.policies import HeuristicAgent
from custom_game.rollout_baseline import RolloutAgent
from custom_game.rollout import POMCPAgent
from custom_game.legacy import LegacyAgent
from web.student_policy import StudentPolicy, StudentUnavailable

# Bound CPU work across rooms while keeping every socket handler responsive.
BOT_SLOTS = threading.BoundedSemaphore(2)

BOT_TYPES = ('rollout','rollout_baseline','tree','balanced','aggressive','cautious','disruptive','base','smart','bayesian','bayesian_v2','distilled_student')


class SafeQuickPolicy:
    """A recovery-only policy whose result always comes from the legal menu."""
    def choose(self, observation):
        try:
            action = HeuristicAgent('balanced').choose(observation)
            if action in observation.legal: return action
        except Exception:
            pass
        return observation.legal[0]


def card_json(card):
    return {'card':str(card),'rank':card.rank,'suit':card.suit,'value':card.value}


class HouseManager:
    def __init__(self,socketio):
        self.socketio=socketio
        self.lobby_players=OrderedDict()
        self.human_players={}
        self.game=None
        self.game_active=False
        self._connected=set()
        self._started=False
        self._lock=threading.RLock()
        self.round_id=None
        self.policies={}
        self.last_error=None
        self._view_revisions={}
        self._driver_round=None
        self.covered_players={}
        self._control_epoch=0
        self.bot_error=None
        self._failed_player=None
        self.quick_bots=False
        self.recovery_notice=None
        self.on_recovery_change=lambda: None

    def add_lobby_player(self,player_id,name,ptype):
        if ptype not in ('human',)+BOT_TYPES: raise ValueError('Unknown player type')
        if any(info['name']==name for info in self.lobby_players.values()): raise ValueError('Use a different player name')
        self.lobby_players[player_id]={'id':player_id,'name':name,'type':ptype}

    def remove_lobby_player(self,player_id):
        self.lobby_players.pop(player_id,None)

    def get_lobby_state(self):
        return {'players':list(self.lobby_players.values()),'can_start':2<=len(self.lobby_players)<=6}

    def start_game(self):
        with self._lock:
            if not 2<=len(self.lobby_players)<=6: raise ValueError('Need 2–6 players')
            # Construct optional policies before replacing any completed round/lobby.
            policies={}
            humans={pid:i for i,(pid,info) in enumerate(self.lobby_players.items()) if info['type']=='human'}
            for i,info in enumerate(self.lobby_players.values()):
                kind=info['type']
                if kind=='human': continue
                policies[i]=(StudentPolicy(i,len(self.lobby_players)) if kind=='distilled_student' else
                             RolloutAgent() if kind in ('rollout','rollout_baseline') else
                             POMCPAgent() if kind=='tree' else
                             LegacyAgent(kind) if kind in ('base','smart','bayesian','bayesian_v2') else HeuristicAgent(kind))
            game=Game(tuple(p['name'] for p in self.lobby_players.values()))
            self.round_id=uuid.uuid4().hex
            self._reset_recovery()
            self._view_revisions={}
            self.human_players=humans
            self.policies=policies
            self.game=game
            self.game_active=True
            self._connected=set()
            self._started=False
            self.last_error=None
            self._queue_student_observations()
            if not self.human_players: self._launch()
            return {pid:f'/game/{pid}' for pid in self.human_players}

    def _queue_student_observations(self):
        if self.game.phase == 'over' or self.quick_bots: return  # No terminal frame or unused fallback memory.
        for player, policy in self.policies.items():
            if isinstance(policy, StudentPolicy):
                policy.queue_observation(self.game.observation(player, include_history=False))

    def _step(self, action):
        self.game.step(action)
        self._queue_student_observations()

    def restart_same_players(self): return self.start_game()

    def reset(self):
        with self._lock:
            self.round_id=None
            self._reset_recovery()
            self._view_revisions={}
            self.game=None
            self.game_active=False
            self.human_players={}
            self.policies={}
            self.lobby_players=OrderedDict()
            self._started=False

    def _reset_recovery(self):
        self.covered_players={}
        self._control_epoch+=1
        self.bot_error=None
        self.last_error=None
        self._failed_player=None
        self.quick_bots=False
        self.recovery_notice=None

    def _automated_turn(self):
        if not self.game or self.game.phase == 'over': return False
        human = next((pid for pid, p in self.human_players.items()
                      if p == self.game.decision_player), None)
        return human is None or human in self.covered_players

    def cover_disconnected_player(self, player_id):
        """Transport checks ownership, absence and grace before calling this."""
        with self._lock:
            if not self.game or self.game.phase == 'over' or player_id not in self.human_players:
                raise ValueError('That seat cannot be covered in this round.')
            if player_id in self.covered_players: raise ValueError('A temporary bot already covers that seat.')
            self.covered_players[player_id]=SafeQuickPolicy()
            self._control_epoch+=1  # invalidate any already-computing choice
            self.recovery_notice='The host enabled temporary bot cover. Returning players reclaim their own seats.'
            self._broadcast()
            self.on_recovery_change()
            self._launch()

    def recover_bot(self, error_id, mode):
        with self._lock:
            if not self.bot_error or error_id != self.bot_error['id']:
                raise ValueError('That bot interruption has already been handled.')
            if mode not in ('retry', 'quick_bots'): raise ValueError('Choose retry or quick bots.')
            if mode == 'quick_bots': self.quick_bots=True
            self.recovery_notice=('The host enabled quick bots for the rest of this round.'
                                  if mode == 'quick_bots' else 'The host retried automated play.')
            self.bot_error=None
            self.last_error=None
            self._failed_player=None
            self._control_epoch+=1
            self.on_recovery_change()
            self._launch()

    def on_human_joined(self,player_id):
        with self._lock:
            self._connected.add(player_id)
            if player_id in self.covered_players:
                del self.covered_players[player_id]
                self._control_epoch+=1
                if self._failed_player == self.human_players[player_id]:
                    self.bot_error=None
                    self.last_error=None
                    self._failed_player=None
                self.recovery_notice='A returning player reclaimed their seat. Already completed moves remain in play.'
                self._broadcast()
                self.on_recovery_change()
            self.send_state_to_player(player_id)
            if self._started or self._connected>=set(self.human_players): self._launch()

    def _launch(self):
        self._started=True
        if self.bot_error or not self.game or not self._automated_turn(): return
        if self._driver_round == self.round_id: return
        self._driver_round = self.round_id
        threading.Thread(target=self._drive,args=(self.round_id,),daemon=True).start()

    def view(self,player_id):
        p=self.human_players[player_id]
        g=self.game
        obs=g.observation(p)
        seen=obs.cards()
        def hand(owner):
            result=[]
            for i,token in enumerate(obs.hands[owner]):
                card=g.values[token] if g.phase=='over' else seen.get(token)
                entry={'position':i,'known':card is not None,'compromised':any(token in k for q,k in enumerate(obs.knowledge) if q!=owner)}
                if card: entry.update(card_json(card))
                result.append(entry)
            return result
        state={'your_name':obs.names[p],'your_index':p,'own_hand':hand(p),
               'opponents':[{'name':name,'index':q,'hand_size':len(obs.hands[q]),'cards':hand(q)} for q,name in enumerate(obs.names) if q!=p],
               'discard_top':card_json(seen[obs.discard[-1]]) if obs.discard else None,
               'deck_count':obs.deck_count,'current_player':obs.names[obs.decision_player] if obs.decision_player >= 0 else None,
               'is_your_turn':obs.decision_player==p and obs.phase!='over',
               'cambio_called':obs.caller is not None,'cambio_caller':obs.names[obs.caller] if obs.caller is not None else None,
               'log':list(obs.history),'round_id':self.round_id,'phase':obs.phase,
               'legal':[{'kind':a.kind,'args':list(a.args)} for a in obs.legal],
               'king_targets':list(obs.king_targets),
               'current_player_type':('temporary_bot' if any(self.human_players[pid] == obs.decision_player for pid in self.covered_players) else list(self.lobby_players.values())[obs.decision_player]['type']) if obs.decision_player >= 0 else None,
               'held':card_json(seen[obs.held]) if obs.held in seen else None}
        if g.phase=='over':
            state['scores']=list(g.scores())
            state['winners']=[g.names[q] for q in g.winners()]
            state['results']=[{'name':name,'cards':[card_json(g.values[t]) for t in g.hands[q]],'score':g.scores()[q]} for q,name in enumerate(g.names)]
        # Transport versions count viewer-visible changes, not private engine
        # transitions. Silent opponent passes cannot leak through revision gaps.
        previous = self._view_revisions.get(player_id)
        revision = 0 if previous is None else previous[0] + (previous[1] != state)
        self._view_revisions[player_id] = (revision, deepcopy(state))
        return dict(state, revision=revision)

    def send_state_to_player(self,player_id):
        if self.game and player_id in self.human_players:
            self.socketio.emit('house_state',self.view(player_id),room=player_id)

    def _broadcast(self):
        for pid in self.human_players: self.send_state_to_player(pid)

    def submit_decision(self,player_id,data):
        with self._lock:
            if not self.game or player_id not in self.human_players: return
            if not isinstance(data,dict):
                self.socketio.emit('error',{'message':'Invalid decision.'},room=player_id)
                return
            p=self.human_players[player_id]
            if (self.game.phase=='over' or player_id in self.covered_players or p!=self.game.decision_player or
                data.get('round_id')!=self.round_id or data.get('revision')!=self.view(player_id)['revision']):
                self.socketio.emit('error',{'message':'That action is out of date. Please choose again.'},room=player_id)
                self.send_state_to_player(player_id)
                return
            try:
                args=data.get('args',[])
                if not isinstance(data.get('kind'),str) or not isinstance(args,list) or len(args)>4 or any(type(x) is not int for x in args): raise ValueError('Invalid target')
                self._step(Action(data.get('kind'),tuple(args)))
            except (ValueError,TypeError):
                self.socketio.emit('error',{'message':'That move is not legal in this phase.'},room=player_id)
                self.send_state_to_player(player_id)
                return
            self._broadcast()
            self._launch()
            return True

    def _drive(self,round_id):
        epoch=None
        revision=None
        try:
            while True:
                with self._lock:
                    if round_id!=self.round_id or self.bot_error: return
                    g=self.game
                    self._broadcast()
                    if not self._automated_turn(): return
                    p=g.decision_player
                    obs=g.observation(p,include_history=False)
                    human=next((pid for pid, index in self.human_players.items() if index == p), None)
                    policy=(SafeQuickPolicy() if self.quick_bots else
                            self.covered_players[human] if human else self.policies[p])
                    revision=g.revision
                    epoch=self._control_epoch
                with BOT_SLOTS:
                    with self._lock:
                        if (round_id != self.round_id or epoch != self._control_epoch or
                            revision != self.game.revision): return
                    action=policy.choose(obs)
                with self._lock:
                    if (round_id!=self.round_id or epoch!=self._control_epoch or
                        revision!=self.game.revision): return
                    self._step(action)
        except Exception as exc:
            with self._lock:
                if (round_id==self.round_id and epoch==self._control_epoch and
                    self.game and revision==self.game.revision):
                    self.last_error=f'{type(exc).__name__}: {exc}'
                    self._failed_player=self.game.decision_player
                    # Never send exception text, bot observation, or private actor identity.
                    self.bot_error={'id':uuid.uuid4().hex,
                                    'message':str(exc) if isinstance(exc,StudentUnavailable) else 'Automated play paused because a bot could not choose a legal move.'}
                    self.on_recovery_change()
                    logging.getLogger(__name__).exception('Bot decision failed; host recovery is available')
        finally:
            with self._lock:
                if self._driver_round == round_id:
                    self._driver_round = None
                    if round_id == self.round_id and not self.bot_error and self._automated_turn():
                        self._launch()
