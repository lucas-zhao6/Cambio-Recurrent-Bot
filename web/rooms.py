"""In-memory room/seat ownership. Nothing here changes the game rules."""
from collections import deque
from dataclasses import dataclass, field
import secrets
import math
import threading
import time

from web.house_manager import HouseManager
from web.chat import RoomChat


DISCONNECT_GRACE_SECONDS = 30


class RoomTransport:
    def __init__(self, socketio, code):
        self.socketio, self.code = socketio, code

    def emit(self, event, data, room=None):
        self.socketio.emit(event, data, to=f'{self.code}:seat:{room}')

    def emit_public(self, event, data):
        self.socketio.emit(event, data, to=self.code)


@dataclass
class Room:
    code: str
    host: str
    manager: HouseManager
    owners: dict = field(default_factory=dict)  # opaque browser identity -> seat
    connections: dict = field(default_factory=dict)  # socket -> seat
    touched: float = field(default_factory=time.monotonic)
    disconnected_since: dict = field(default_factory=dict)
    grace_seconds: int = DISCONNECT_GRACE_SECONDS
    chat: RoomChat = field(default_factory=RoomChat)

    def __post_init__(self):
        self.manager.on_recovery_change = self.publish_recovery

    def disconnect_remaining(self, seat):
        since = self.disconnected_since.get(seat)
        if seat in self.connections.values() or since is None: return None
        return max(0, math.ceil(self.grace_seconds - (time.monotonic() - since)))

    def recovery(self):
        # Only public connection/control facts. No engine actor, phase, cards or revision.
        m = self.manager
        return {'round_id': m.round_id, 'active': m.game_active,
                'host_seat': self.owners.get(self.host), 'grace_seconds': self.grace_seconds,
                'disconnected': [{'id': pid, 'name': info['name'],
                                  'seconds_remaining': self.disconnect_remaining(pid),
                                  'covered': pid in m.covered_players}
                                 for pid, info in m.lobby_players.items()
                                 if info['type'] == 'human' and self.disconnect_remaining(pid) is not None],
                'bot_error': m.bot_error, 'quick_bots': m.quick_bots, 'notice': m.recovery_notice}

    def publish_recovery(self):
        self.manager.socketio.emit_public('recovery_state', self.recovery())


    @property
    def lock(self):
        return self.manager._lock

    def public(self, identity):
        m = self.manager
        online = set(self.connections.values())
        return {'code': self.code, 'players': [dict(p, connected=p['type'] != 'human' or pid in online,
                 host=pid == self.owners.get(self.host)) for pid, p in m.lobby_players.items()],
                'your_seat': self.owners.get(identity), 'is_host': identity == self.host,
                'active': m.game_active, 'can_start': 2 <= len(m.lobby_players) <= 6 and not m.game_active,
                'url': f'/room/{self.code}'}


class RoomRegistry:
    def __init__(self, socketio, max_rooms=100, ttl=21600):
        self.socketio, self.max_rooms, self.ttl = socketio, max_rooms, ttl
        self.rooms = {}
        self.bindings = {}  # socket -> (room code, identity, seat)
        self.rates = {}
        self.lock = threading.RLock()

    def create(self, identity, name):
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 20:
            raise ValueError('Use a name between 1 and 20 characters.')
        with self.lock:
            now = time.monotonic()
            for code, room in list(self.rooms.items()):
                if not room.connections and now - room.touched > self.ttl:
                    room.manager.reset()
                    del self.rooms[code]
            if len(self.rooms) >= self.max_rooms:
                raise ValueError('The server is full. Please try later.')
            alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
            while True:
                code = ''.join(secrets.choice(alphabet) for _ in range(6))
                if code not in self.rooms: break
            room = Room(code, identity, HouseManager(RoomTransport(self.socketio, code)))
            self.rooms[code] = room
            self.claim(room, identity, name)
            return room

    def get(self, code):
        if not isinstance(code, str): raise ValueError('Enter a room code.')
        room = self.rooms.get(code.upper().strip())
        if not room: raise ValueError('Room not found or expired. Check the code or create a table.')
        return room

    def claim(self, room, identity, name):
        with room.lock:
            if identity in room.owners: return room.owners[identity]
            if room.manager.game_active: raise ValueError('This round has already started. Join after the host returns to the lobby.')
            if len(room.manager.lobby_players) >= 6: raise ValueError('This table is full (6 seats).')
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 20:
                raise ValueError('Use a name between 1 and 20 characters.')
            seat = secrets.token_hex(12)
            room.manager.add_lobby_player(seat, name.strip(), 'human')
            room.owners[identity] = seat
            return seat

    def allow(self, sid):
        now = time.monotonic()
        with self.lock:
            queue = self.rates.setdefault(sid, deque())
            while queue and queue[0] < now - 10: queue.popleft()
            if len(queue) >= 80: return False
            queue.append(now)
            return True
