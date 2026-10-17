"""Transport isolation with independent cookie jars and live Socket.IO handlers."""
import importlib
from copy import deepcopy
from custom_game.engine import Action, Game, full_deck
from web.house_manager import HouseManager

import pytest
from web.rooms import RoomRegistry


@pytest.fixture
def server(monkeypatch):
    module = importlib.import_module('web.app')
    monkeypatch.setattr(module, 'registry', RoomRegistry(module.socketio))
    monkeypatch.setitem(module.app.config, 'TRUSTED_HOSTS', None)
    monkeypatch.setitem(module.app.config, 'SESSION_COOKIE_SECURE', False)
    monkeypatch.setitem(module.app.config, 'SESSION_COOKIE_NAME', 'session')
    monkeypatch.setattr(module.socketio.server.eio, 'cors_allowed_origins', None)
    return module


class Client:
    def __init__(self, server, http=None):
        self.server = server
        self.http = http or server.app.test_client()
        self.http.get('/')
        self.socket = server.socketio.test_client(server.app, flask_test_client=self.http)
        self.code = None
        self.seat = None

    def send(self, event, **data):
        self.socket.emit(event, dict(room_code=self.code, **data))
        return self.received()

    def received(self):
        return self.socket.get_received()

    def create(self, name='Alice'):
        self.send('create_room', name=name)
        room = next(r for r in self.server.registry.rooms.values() if r.host == self.identity)
        self.code, self.seat = room.code, room.owners[self.identity]
        return room

    @property
    def identity(self):
        with self.http.session_transaction() as session: return session['identity']

    def join(self, room, name='Bob'):
        self.code = room.code
        messages = self.send('join_room', name=name)
        self.seat = room.owners.get(self.identity)
        return messages

    def act(self, room, action=None, payload=None):
        state = room.manager.view(self.seat)
        action = action or (state['legal'][0] if payload is None else {})
        return self.send('decision', player_id=self.seat, decision=payload or dict(action, revision=state['revision'], round_id=state['round_id']))


def table(server, monkeypatch, bots=False, *, visibility=False, opening=False):
    alice, bob = Client(server), Client(server)
    room = alice.create()
    bob.join(room)
    monkeypatch.setattr(room.manager, '_launch', lambda: None)
    if bots: alice.send('add_player', name='Robin', type='balanced')
    alice.send('set_card_visibility',keep_cards_visible=visibility)
    alice.send('start_game')
    if not opening:
        room.manager._opening_active=False;room.manager._opening_waiting.clear()
    return room, alice, bob


def states(messages):
    return [m['args'][0] for m in messages if m['name'] == 'house_state']


def errors(messages):
    return [m for m in messages if m['name'] == 'error']



class Socket:
    def __init__(self): self.messages=[]
    def emit(self,event,data,room=None): self.messages.append((event,deepcopy(data),room))


def manager(*, visibility=False, opening=False):
    m=HouseManager(Socket())
    m.add_lobby_player('you','You','human')
    m.add_lobby_player('other','Other','human')
    m.set_card_visibility(visibility)
    m.start_game()
    m._launch=lambda:None
    if not opening:
        m._opening_active=False;m._opening_waiting.clear()
    return m


def arranged(own=('3C', '4C', '5C', '6C'), other=('AH', '2H', '3H', '4H'), draw='2S'):
    pool = full_deck()
    selected = []
    for name in (*own, *other, draw):
        card = next(c for c in pool if str(c) == name)
        pool.remove(card)
        selected.append(card)
    return Game(('You', 'Bot'), deck=selected + pool)



def matching_world():
    pool = full_deck()
    prefix = []
    for name in ('3C','4C','5C','6C','2H','AH','3H','4H','2D','AD','3D','4D','2S'):
        card = next(c for c in pool if str(c) == name)
        pool.remove(card); prefix.append(card)
    g = Game(('You','A','B'), deck=prefix + pool)
    g.step(Action('draw'))
    return g
