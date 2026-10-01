"""Optional, read-only bridge to the validated recurrent student checkpoint.

Imports no Torch in the normal web environment. Only engine-created observations
are queued; inference and model loading happen in the existing bot worker.
"""
from collections import deque
import hashlib
import importlib.util
import io
from pathlib import Path
import threading

from custom_game.engine import Observation

CHECKPOINT = Path(__file__).resolve().parents[1] / 'benchmarks/distillation-pilot-v1/student.pt'
CHECKPOINT_SHA256 = '33b3c21f680f2891efd8209e04e410fffb83b911d3ab5de5cc865a95ab856640'
SUPPORTED_PHASES = frozenset(('draw','action','peek_own','peek_other','blind_swap','king_target',
                              'king_decide','snap','call','snap_window'))
MAX_PENDING_FRAMES = 512
_MODEL = None
_MODEL_LOCK = threading.Lock()


class StudentUnavailable(ValueError):
    """Messages are intentionally safe to show publicly: no observations or paths."""


def student_status():
    if importlib.util.find_spec('torch') is None or importlib.util.find_spec('numpy') is None:
        return {'available': False, 'message': 'Unavailable on this server: the optional student runtime is not enabled.'}
    if not CHECKPOINT.is_file():
        return {'available': False, 'message': 'Unavailable on this server: the validated student checkpoint is missing.'}
    return {'available': True, 'message': 'Experimental. Trained on duels; strength against humans and larger tables is not established.'}


def checked_checkpoint():
    status = student_status()
    if not status['available']: raise StudentUnavailable('Distilled student: ' + status['message'])
    try: data = CHECKPOINT.read_bytes()
    except OSError:
        raise StudentUnavailable('Distilled student unavailable: the checkpoint cannot be read.') from None
    if hashlib.sha256(data).hexdigest() != CHECKPOINT_SHA256:
        raise StudentUnavailable('Distilled student unavailable: the checkpoint does not match the validated model.')
    return data


def load_model():
    global _MODEL
    with _MODEL_LOCK:
        if _MODEL is None:
            data = checked_checkpoint()
            try:
                import torch
                from distillation.student import load_student
                torch.set_num_threads(1)  # CPU-only, one Torch thread in this server process.
                model, metadata = load_student(io.BytesIO(data))
                model.requires_grad_(False)
                if sum(p.numel() for p in model.parameters()) != 219010:
                    raise ValueError('Unexpected architecture')
                _MODEL = model
            except Exception:
                raise StudentUnavailable('Distilled student unavailable: the model could not be loaded by this server runtime.') from None
        return _MODEL


class StudentPolicy:
    def __init__(self, player, players):
        if type(player) is not int or type(players) is not int or not 2 <= players <= 6 or not 0 <= player < players:
            raise StudentUnavailable('Distilled student supports tables of 2–6 players.')
        checked_checkpoint()  # Fail before a game is dealt; never choose a hidden fallback.
        self.player, self.players = player, players
        self.agent = None
        self._pending = deque()
        self._last_queued = None
        self._queue_lock = threading.Lock()
        self._inference_lock = threading.Lock()
        self._error = None

    def queue_observation(self, observation):
        with self._queue_lock:
            if self._error: return
            if (type(observation) is not Observation or observation.player != self.player or
                len(observation.names) != self.players or observation.history or
                observation.phase not in SUPPORTED_PHASES or
                any(len(hand) > 4 for hand in observation.hands)):
                self._error = 'Distilled student unavailable for this observation format or table. The host can choose quick-bot recovery.'
                return
            if observation == self._last_queued: return
            if len(self._pending) >= MAX_PENDING_FRAMES:
                self._error = 'Distilled student paused: too many pending observations. The host can choose quick-bot recovery.'
                return
            self._pending.append(observation)
            self._last_queued = observation

    def choose(self, observation):
        with self._inference_lock:
            self.queue_observation(observation)
            with self._queue_lock:
                if self._error: raise StudentUnavailable(self._error)
                frames = list(self._pending)
                self._pending.clear()
            if observation.decision_player != self.player or not observation.legal:
                raise StudentUnavailable('Distilled student needs its own legal decision.')
            if self.agent is None:
                from distillation.student import StudentAgent
                self.agent = StudentAgent(load_model(), seed=0, sample=False)
            try:
                for frame in frames: self.agent.observe(frame)
                action = self.agent.choose(observation)
                if action not in observation.legal: raise ValueError('Illegal model output')
                return action
            except StudentUnavailable:
                raise
            except Exception:
                # Recurrent state may have partially advanced: do not silently retry it.
                self._error = 'Distilled student paused because inference could not process this view. The host can choose quick-bot recovery.'
                raise StudentUnavailable(self._error) from None
