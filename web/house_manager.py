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
from web.student_policy import BOT_TYPE as STUDENT_TYPE, StudentPolicy, StudentUnavailable
from web.replays import ReplayRecorder
from web.hand_slots import HandSlots

# Bound CPU work across rooms while keeping every socket handler responsive.
BOT_SLOTS = threading.BoundedSemaphore(2)

BOT_TYPES = (STUDENT_TYPE,'rollout_baseline','tree','balanced','aggressive','cautious')
RETIRED_BOT_TYPES = ('base','smart','bayesian','bayesian_v2','rollout','disruptive','timing_teacher')
RETIRED_BOT_MESSAGE = ('This legacy bot type is retired for the current rules. '
                       'Choose a supported bot; no bot was substituted.')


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
        self._hand_slots=None
        self.game_active=False
        self._connected=set()
        self._started=False
        self._lock=threading.RLock()
        self.round_id=None
        self._round_players=()
        self._scored_round=None
        self.on_wins_changed=lambda: None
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
        # Presentation only: engine knowledge, legal menus and bot memory stay intact.
        self.keep_cards_visible=False
        self.next_keep_cards_visible=False
        self._starter_queue=[]
        self._opening_active=False
        self._opening_waiting=set()
        self._pending_peeks={}
        self.replay=ReplayRecorder(self)

    def check_name_available(self, name):
        if any(p['name'] == name for p in self.lobby_players.values()):
            raise ValueError('Use a different player name')

    def add_lobby_player(self,player_id,name,ptype):
        if ptype in RETIRED_BOT_TYPES: raise ValueError(RETIRED_BOT_MESSAGE)
        if ptype == 'distilled_student': raise ValueError('The legacy v1.3 student is retired. Select OPD student for the current rules.')
        if ptype not in ('human',)+BOT_TYPES: raise ValueError('Unknown player type')
        self.check_name_available(name)
        # Keep the same lobby portrait when a neighbor leaves or the starter rotates.
        occupied = {p['portrait'] for p in self.lobby_players.values()}
        portrait = next(i for i in range(len(occupied) + 1) if i not in occupied)
        self.lobby_players[player_id]={'id':player_id,'name':name,'type':ptype,'wins':0,'portrait':portrait}

    def remove_lobby_player(self,player_id):
        self.lobby_players.pop(player_id,None)

    def get_lobby_state(self):
        return {'players':list(self.lobby_players.values()),'can_start':2<=len(self.lobby_players)<=6}

    def start_game(self):
        with self._lock:
            if not 2<=len(self.lobby_players)<=6: raise ValueError('Need 2–6 players')
            if any(p['type'] in RETIRED_BOT_TYPES for p in self.lobby_players.values()):
                raise ValueError(RETIRED_BOT_MESSAGE)
            if any(p['type']=='distilled_student' for p in self.lobby_players.values()):
                raise ValueError('The legacy v1.3 student is retired. Remove its seat before dealing; no bot was substituted.')
            # Construct optional policies before replacing any completed round/lobby.
            order=[pid for pid in self._starter_queue if pid in self.lobby_players]
            order.extend(pid for pid in self.lobby_players if pid not in order)
            participants=OrderedDict((pid,self.lobby_players[pid]) for pid in order)
            policies={}
            humans={pid:i for i,(pid,info) in enumerate(participants.items()) if info['type']=='human'}
            for i,info in enumerate(participants.values()):
                kind=info['type']
                if kind=='human': continue
                if kind == STUDENT_TYPE:
                    policies[i] = StudentPolicy(i, len(participants))
                elif kind == 'rollout_baseline':
                    policies[i] = RolloutAgent()
                elif kind == 'tree':
                    policies[i] = POMCPAgent()
                else:
                    policies[i] = HeuristicAgent(kind)
            game=Game(tuple(p['name'] for p in participants.values()))
            self.replay.finish('abandoned')
            self.lobby_players=participants
            self._starter_queue=order[1:]+order[:1]
            self.keep_cards_visible=self.next_keep_cards_visible
            self.round_id=uuid.uuid4().hex
            self._round_players=tuple(participants)
            self._reset_recovery()
            self._view_revisions={}
            self.human_players=humans
            self.policies=policies
            self.game=game
            self._hand_slots=HandSlots(game)
            self._pending_peeks={}
            self._opening_waiting=set(humans)
            self._opening_active=bool(self._opening_waiting)
            self.game_active=True
            self._connected=set()
            self._started=False
            self.last_error=None
            self.replay.start()
            if not self.human_players: self._launch()
            return {pid:f'/game/{pid}' for pid in self.human_players}

    def _slots(self):
        # A replacement Game is a new deal, including deterministic test fixtures.
        if self._hand_slots is None or self._hand_slots.game is not self.game:
            self._hand_slots=HandSlots(self.game)
        return self._hand_slots

    def _step(self, action, *, automatic=None):
        if self._opening_active: raise ValueError('Wait for everyone to finish their opening peek.')
        player=self.game.decision_player
        slots=self._slots()
        event_start=len(self.game.events)
        self.game.step(action)
        slots.advance(action,player,event_start)
        self._record_completed_round()
        self.replay.step(action, player, automatic=automatic)
        if not self.keep_cards_visible and action.kind in ('peek', 'king_peek'):
            slots=([action.args] if action.kind == 'peek' else
                   [(player, action.args[0]), (action.args[1], action.args[2])])
            for pid,p in self.human_players.items():
                if p == player and pid not in self.covered_players:
                    self._pending_peeks[pid]=self._peek(player, slots)

    def _record_completed_round(self):
        """Credit server-scored winners once, against this round's stable seat IDs."""
        if not self.game or self.game.phase != 'over' or not self.round_id:
            return False
        if self._scored_round == self.round_id: return False
        for index in self.game.winners():
            player=self.lobby_players.get(self._round_players[index])
            if player is not None: player['wins']=player.get('wins',0)+1
        self._scored_round=self.round_id
        self.on_wins_changed()
        return True

    def _peek(self, player, slots):
        # Never read hidden values here: the actor's authorized observation is the
        # only source of faces. This one-shot payload is not retained in snapshots.
        obs=self.game.observation(player, include_history=False)
        return [{'owner':owner, 'position':self._slots().position(owner,pos), **card_json(obs.at(owner,pos))}
                for owner,pos in slots if obs.at(owner,pos) is not None]

    def set_card_visibility(self, enabled):
        with self._lock:
            if type(enabled) is not bool: raise ValueError('Choose on or off.')
            changed=self.next_keep_cards_visible != enabled
            self.next_keep_cards_visible=enabled
            if changed: self.replay.record('next_game_settings', {'keep_cards_visible':enabled})
            return changed

    def acknowledge_opening(self, player_id, round_id):
        with self._lock:
            if round_id != self.round_id or player_id not in self.human_players:
                raise ValueError('This opening peek belongs to another round.')
            if not self._opening_active or player_id not in self._opening_waiting: return False
            if player_id in self.covered_players: raise ValueError('Rejoin your seat before playing.')
            self._opening_waiting.remove(player_id)
            self.replay.record('opening_ready', {'seat':self.human_players[player_id], 'source':'human'})
            self._finish_opening()
            self._broadcast()
            self._launch()
            return True

    def _finish_opening(self):
        if not self._opening_active or self._opening_waiting: return
        self._opening_active=False
        # Bots are ready immediately. All human seats explicitly acknowledge
        # their permitted opening cards before the first automatic draw.
        if not self._automated_turn(): self._step(Action('draw'), automatic=True)

    def restart_same_players(self): return self.start_game()

    def reset(self):
        with self._lock:
            self.replay.finish('abandoned')
            self.round_id=None
            self._round_players=()
            self._scored_round=None
            self._reset_recovery()
            self._view_revisions={}
            self.game=None
            self._hand_slots=None
            self._pending_peeks={}
            self._opening_active=False
            self._opening_waiting=set()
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
        if self._opening_active or not self.game or self.game.phase == 'over': return False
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
            self.replay.record('cover', {'seat':self.human_players[player_id]})
            if player_id in self._opening_waiting:
                self._opening_waiting.remove(player_id)
                self.replay.record('opening_ready', {'seat':self.human_players[player_id], 'source':'host_bot_cover'})
                self._finish_opening()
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
            self.replay.record('bot_recovery', {'mode':mode})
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
                if self._opening_active: self._opening_waiting.add(player_id)
                self.replay.record('reclaim', {'seat':self.human_players[player_id]})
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
        with self._lock:
            return self._view(player_id)

    def _view(self,player_id):
        p=self.human_players[player_id]
        g=self.game
        slots=self._slots()
        obs=g.observation(p)
        seen=obs.cards()
        wins=[self.lobby_players[pid].get('wins',0) for pid in self._round_players]
        def hand(owner):
            result=[]
            for i,token in enumerate(obs.hands[owner]):
                card=g.values[token] if g.phase=='over' else seen.get(token) if self.keep_cards_visible else None
                entry={'position':slots.position(owner,i),'known':card is not None,'compromised':any(token in k for q,k in enumerate(obs.knowledge) if q!=owner)}
                if card: entry.update(card_json(card))
                result.append(entry)
            return result
        # Human snap controls expose ownership only, never rank or memory.
        legal=[{'kind':a.kind,'args':slots.action_args(a.kind,a.args,p)} for a in obs.legal]
        if obs.phase=='snap':
            legal=[{'kind':'snap','args':[]}] + [{'kind':'snap','args':[slots.position(p,i)]} for i in obs.snap_targets]
        state={'your_wins':wins[p],'your_name':obs.names[p],'your_index':p,'own_hand':hand(p),'hand_capacity':slots.capacity[p],
               'opponents':[{'name':name,'wins':wins[q],'index':q,'hand_size':len(obs.hands[q]),'hand_capacity':slots.capacity[q],'cards':hand(q)} for q,name in enumerate(obs.names) if q!=p],
               'discard_top':card_json(seen[obs.discard[-1]]) if obs.discard else None,
               'deck_count':obs.deck_count,'current_player':obs.names[obs.decision_player] if obs.decision_player >= 0 else None,
               'is_your_turn':(player_id in self._opening_waiting) if self._opening_active else obs.decision_player==p and obs.phase!='over',
               'cambio_called':obs.caller is not None,'cambio_caller':obs.names[obs.caller] if obs.caller is not None else None,
               'log':slots.history(p,self.keep_cards_visible or g.phase=='over'),
               'keep_cards_visible':self.keep_cards_visible,
               'round_id':self.round_id,'phase':'opening' if self._opening_active else obs.phase,
               'opening_pending':self._opening_active and player_id in self._opening_waiting,
               'opening_cards':self._peek(p,[(p,0),(p,1)]) if self._opening_active and player_id in self._opening_waiting else [],
               'legal':[] if self._opening_active else legal,
               'snap_targets':[slots.position(p,i) for i in obs.snap_targets] if not self._opening_active else [],
               'snap_event':deepcopy(slots.snap),
               'king_targets':slots.action_args('king_peek',obs.king_targets,g.actor),
               'current_player_type':('temporary_bot' if any(self.human_players[pid] == obs.decision_player for pid in self.covered_players) else list(self.lobby_players.values())[obs.decision_player]['type']) if obs.decision_player >= 0 else None,
               'held':card_json(seen[obs.held]) if obs.held in seen else None}
        if g.phase=='over':
            state['scores']=list(g.scores())
            state['winners']=[g.names[q] for q in g.winners()]
            state['results']=[{'name':name,'wins':wins[q],'cards':[card_json(g.values[t]) for t in g.hands[q]],'score':g.scores()[q]} for q,name in enumerate(g.names)]
        # Transport versions count viewer-visible changes, not private engine
        # transitions. Silent opponent passes cannot leak through revision gaps.
        previous = self._view_revisions.get(player_id)
        revision = 0 if previous is None else previous[0] + (previous[1] != state)
        self._view_revisions[player_id] = (revision, deepcopy(state))
        return dict(state, revision=revision)

    def send_state_to_player(self,player_id):
        if self.game and player_id in self.human_players:
            state=self.view(player_id)
            peek=self._pending_peeks.pop(player_id, None)
            if peek and not self.keep_cards_visible and self.game.phase != 'over':
                state=dict(state, peek=peek)
            if self.replay.episode: state=dict(state, replay_recording=True)
            self.replay.delivery(player_id,state)
            self.socketio.emit('house_state',state,room=player_id)

    def _broadcast(self):
        for pid in self.human_players: self.send_state_to_player(pid)
        if self.game and self.game.phase == 'over': self.replay.finish('completed')

    def submit_decision(self,player_id,data):
        with self._lock:
            if not self.game or player_id not in self.human_players: return
            if not isinstance(data,dict):
                self.replay.record('rejected_action', {'seat':self.human_players[player_id], 'reason':'malformed'})
                self.socketio.emit('error',{'message':'Invalid decision.'},room=player_id)
                return
            p=self.human_players[player_id]
            if (self._opening_active or self.game.phase=='over' or player_id in self.covered_players or p!=self.game.decision_player or
                data.get('round_id')!=self.round_id or data.get('revision')!=self.view(player_id)['revision']):
                self.replay.record('rejected_action', {'seat':p, 'reason':'stale_or_not_controller'})
                self.socketio.emit('error',{'message':'That action is out of date. Please choose again.'},room=player_id)
                self.send_state_to_player(player_id)
                return
            try:
                args=data.get('args',[])
                limit=len(self.game.hands[p]) if data.get('kind')=='snap' else 4
                if not isinstance(data.get('kind'),str) or not isinstance(args,list) or len(args)>limit or any(type(x) is not int for x in args): raise ValueError('Invalid target')
                args=self._slots().action_args(data['kind'],args,p,incoming=True)
                self._step(Action(data.get('kind'),tuple(args)))
            except (ValueError,TypeError):
                self.replay.record('rejected_action', {'seat':p, 'reason':'illegal_or_malformed'})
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
                    self.replay.record('bot_error', {'seat':self.game.decision_player})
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
