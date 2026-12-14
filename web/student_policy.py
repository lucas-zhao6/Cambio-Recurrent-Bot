"""The v1.5 OPD student advances memory only on non-forced decisions."""
from functools import lru_cache
from pathlib import Path
import threading

from custom_game.engine import Observation
from distillation.inference import Network, Seat

BOT_TYPE = 'opd_student_v15'
CHECKPOINT = Path(__file__).resolve().parents[1] / 'distillation' / 'student-v15.npz'
CHECKPOINT_SHA256 = '5a11749a417cfb815547772b295327d52487f3a7922e2a40d6d1c18fabbb2ca1'


class StudentUnavailable(ValueError):
    """Messages are safe to show to players."""


@lru_cache(maxsize=1)
def load_model():
    try:
        net = Network.read(CHECKPOINT, CHECKPOINT_SHA256)
        if net.width != 256 or sum(v.size for v in net.w.values()) != 636673:
            raise ValueError('Unexpected model architecture')
        return net
    except Exception:
        raise StudentUnavailable('OPD student could not load the verified v1.5 model.') from None


class StudentPolicy:
    def __init__(self, player, players):
        if not 2 <= players <= 6 or not 0 <= player < players:
            raise StudentUnavailable('OPD student requires a valid seat at a 2–6 player table.')
        self.players = players
        self.agent = Seat(load_model(), player)
        self._inference_lock = threading.Lock()

    def choose(self, observation):
        if (not isinstance(observation, Observation) or observation.history or
                len(observation.hands) != self.players or observation.player != self.agent.seat):
            raise StudentUnavailable('OPD student needs its own filtered view.')
        with self._inference_lock:
            try:
                action = self.agent.choose(observation)
                if action not in observation.legal:
                    raise ValueError('Invalid decision')
                return action
            except Exception:
                raise StudentUnavailable('OPD student paused. The host can choose quick-bot recovery.') from None
