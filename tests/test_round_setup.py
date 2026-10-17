"""Pending room settings, fair opening readiness and identity-based rotation."""
from collections import OrderedDict
from copy import deepcopy
import time
import pytest
from custom_game.engine import Action
from web.house_manager import HouseManager
from tests.visibility_support import Client,server,Socket,table,states,errors


def finish(m):
    for pid in list(m._opening_waiting):m.acknowledge_opening(pid,m.round_id)
    while m.game.phase!='over':
        obs=m.game.observation(m.game.decision_player)
        m._step(next((a for a in obs.legal if a.kind=='call'),obs.legal[0]))
    m._broadcast()


@pytest.mark.parametrize('visible',[False,True])
def test_all_humans_ready_before_first_draw_and_own_peek_only(server,monkeypatch,visible):
    a,b,c=Client(server),Client(server),Client(server)
    room=a.create('Me');b.join(room,'Michael');c.join(room,'Dieter')
    m=room.manager;monkeypatch.setattr(m,'_launch',lambda:None)
    a.send('set_card_visibility',keep_cards_visible=visible);a.send('start_game')
    for client in (a,b,c):
        result=client.send('join_game');s=states(result)[-1]
        assert s['phase']=='opening' and s['opening_pending'] and not s['legal']
        assert [(x['owner'],x['position']) for x in s['opening_cards']]==[(s['your_index'],0),(s['your_index'],1)]
        assert all('rank' not in x for p in s['opponents'] for x in p['cards'])
    for client in (b,a):
        assert not errors(client.send('opening_ready',round_id=m.round_id))
        s=m.view(client.seat)
        assert not s['opening_pending'] and not s['opening_cards']
        assert sum(x['known'] for x in s['own_hand'])==(2 if visible else 0)
        assert m.game.revision==0 and m.game.held is None
    c.send('opening_ready',round_id=m.round_id)
    assert not m._opening_active and m.game.phase=='action' and m.game.revision==1
    assert m.view(a.seat)['held'] and m.view(b.seat)['held'] is None


def test_ready_authority_duplicate_and_reconnect(server,monkeypatch):
    room,a,b=table(server,monkeypatch,opening=True);m=room.manager
    a.send('join_game');b.send('join_game')
    assert errors(a.send('opening_ready',round_id=m.round_id,player_id=b.seat))
    outsider=Client(server);outsider.code=room.code
    assert errors(outsider.send('opening_ready',round_id=m.round_id))
    assert errors(a.send('opening_ready',round_id='old-round'))
    # Even a legal engine draw cannot bypass the table gate.
    assert errors(a.act(room,payload={'kind':'draw','args':[],'round_id':m.round_id,'revision':m.view(a.seat)['revision']}))
    with pytest.raises(ValueError):m._step(Action('draw'))
    a.send('opening_ready',round_id=m.round_id)
    assert not errors(a.send('opening_ready',round_id=m.round_id))
    a.socket.disconnect();again=Client(server,http=a.http);s=states(again.join(room))[-1]
    assert not s['opening_pending'] and not s['opening_cards']
    b.socket.disconnect();again_b=Client(server,http=b.http);s=states(again_b.join(room))[-1]
    assert s['opening_pending'] and len(s['opening_cards'])==2
    again_b.send('opening_ready',round_id=m.round_id)
    assert m.game.revision==1
    again_b.send('opening_ready',round_id=m.round_id)
    assert m.game.revision==1


def test_disconnected_seat_requires_explicit_grace_cover(server,monkeypatch):
    room,a,b=table(server,monkeypatch,opening=True);m=room.manager
    a.send('opening_ready',round_id=m.round_id)
    assert errors(a.send('cover_disconnected',round_id=m.round_id,player_id=b.seat))
    b.socket.disconnect()
    assert m._opening_active and b.seat in m._opening_waiting
    assert errors(a.send('cover_disconnected',round_id=m.round_id,player_id=b.seat))
    room.disconnected_since[b.seat]=time.monotonic()-31
    assert not errors(a.send('cover_disconnected',round_id=m.round_id,player_id=b.seat))
    assert not m._opening_active and m.game.revision==1
    again=Client(server,http=b.http);s=states(again.join(room))[-1]
    assert not s['opening_cards'] and not s['opening_pending']


def test_returning_covered_seat_rejoins_still_open_gate():
    m=HouseManager(Socket());m._launch=lambda:None
    for p in ('a','b','c'):m.add_lobby_player(p,p,'human')
    m.start_game();m.cover_disconnected_player('b')
    assert 'b' not in m._opening_waiting and m._opening_active
    m.on_human_joined('b')
    assert 'b' in m._opening_waiting and len(m.view('b')['opening_cards'])==2


def test_stable_roster_cycles_on_every_deal_regardless_of_results():
    m=HouseManager(Socket());m._launch=lambda:None
    for p in ('Me','Michael','Dieter'):m.add_lobby_player(p,p,'human')
    order=[]
    for _ in range(6):
        m.start_game();order.append(tuple(m.game.names));finish(m)
    assert order==[('Me','Michael','Dieter'),('Michael','Dieter','Me'),('Dieter','Me','Michael')]*2


def test_rotation_survives_lobby_departure_new_join_and_failed_start(monkeypatch):
    m=HouseManager(Socket());m._launch=lambda:None
    for p in ('a','b','c'):m.add_lobby_player(p,p,'human')
    m.start_game();finish(m)
    players=m.lobby_players.copy();m.reset();m.lobby_players=players
    m.remove_lobby_player('b');m.add_lobby_player('d','d','human')
    m.start_game();assert m.game.names==('c','a','d');finish(m)
    m.start_game();assert m.game.names==('a','d','c');finish(m)
    before=list(m._starter_queue)
    import web.house_manager as module
    def unavailable(*args):raise ValueError('synthetic unavailable')
    m.add_lobby_player('bot','bot','distilled_student')
    with monkeypatch.context() as patch:
        patch.setattr(module,'StudentPolicy',unavailable)
        with pytest.raises(ValueError):m.start_game()
    assert m._starter_queue==before
    m.remove_lobby_player('bot');m.start_game();assert m.game.names==('d','c','a')


def test_bot_starts_next_round_but_waits_for_human_ready():
    m=HouseManager(Socket());m._launch=lambda:None
    m.add_lobby_player('human','Human','human');m.add_lobby_player('bot','Bot','balanced')
    m.start_game();finish(m);m.start_game()
    assert m.game.names==('Bot','Human') and not m._automated_turn()
    m._drive(m.round_id)
    assert m.game.revision==0 and not m.bot_error
    m.acknowledge_opening('human',m.round_id)
    assert m._automated_turn() and m.game.revision==0
    m._drive(m.round_id)
    assert m.game.revision>0 and not m.bot_error


def test_pending_visibility_chat_and_host_transfer_preserve_current_round(server,monkeypatch):
    room,a,b=table(server,monkeypatch,opening=True,visibility=True);m=room.manager
    before=deepcopy(m.view(b.seat));before_obs=m.game.observation(1)
    a.received();b.received()
    a.send('set_card_visibility',keep_cards_visible=False)
    messages=b.received();system=[x['args'][0] for x in messages if x['name']=='chat_message']
    assert len(system)==1 and system[0]['system'] is True
    assert system[0]['text']=='Host turned card visibility off for the next game.'
    assert m.view(b.seat)==before and m.game.observation(1)==before_obs
    a.send('set_card_visibility',keep_cards_visible=False)
    assert not any(x['name']=='chat_message' for x in b.received())
    a.socket.disconnect();room.disconnected_since[a.seat]=time.monotonic()-31
    b.send('claim_host',round_id=m.round_id)
    again=Client(server,http=a.http);s=states(again.join(room))[-1]
    assert s['keep_cards_visible'] is True and room.public(b.identity)['next_keep_cards_visible'] is False
    finish(m);b.send('play_again',round_id=m.round_id);b.send('start_game')
    assert m.keep_cards_visible is False and m.game.names==('Bob','Alice')
    assert room.chat.history()['messages'][-1]['system'] is True


def test_lobby_switch_beside_room_link_default_off(server):
    a=Client(server);room=a.create()
    html=a.http.get('/room/'+room.code).get_data(as_text=True)
    assert '<summary>Room link</summary>' in html
    assert '<span>Keep cards visible</span>' in html
    assert 'id="lobby-keep-cards-visible" type="checkbox" role="switch" disabled' in html
    assert room.public(a.identity)['next_keep_cards_visible'] is False


def test_lobby_and_postgame_visibility_changes_sync_without_chat(server,monkeypatch):
    a,b=Client(server),Client(server)
    room=a.create();b.join(room)
    monkeypatch.setattr(room.manager,'_launch',lambda:None)
    for stage in ('lobby','postgame','returned-lobby'):
        if stage=='postgame':
            a.send('start_game');finish(room.manager)
        elif stage=='returned-lobby':
            a.send('play_again',round_id=room.manager.round_id)
        before=deepcopy(room.chat.history())
        for enabled in (True,False):
            a.received();b.received()
            messages=a.send('set_card_visibility',keep_cards_visible=enabled)+b.received()
            assert not errors(messages)
            assert not any(m['name']=='chat_message' for m in messages)
            assert room.chat.history()==before
            assert room.public(a.identity)['next_keep_cards_visible'] is enabled
            assert room.public(b.identity)['next_keep_cards_visible'] is enabled
            assert any(m['name']=='lobby_state' for m in messages)


def test_ready_events_and_pending_settings_preserved_in_replay(tmp_path,server,monkeypatch):
    from web.replays import ReplayStore,read_records
    tmp_path.chmod(0o700);server.registry.replay_store=ReplayStore(tmp_path)
    room,a,b=table(server,monkeypatch,opening=True);m=room.manager
    a.send('join_game');b.send('join_game')
    episode=m.replay.episode
    a.send('set_card_visibility',keep_cards_visible=True)
    a.send('opening_ready',round_id=m.round_id);b.send('opening_ready',round_id=m.round_id)
    records=[p for _,p in read_records(m.replay.store.db,episode,'frames')]
    ready=[p for p in records if p['event']=='opening_ready']
    assert [p['data']['seat'] for p in ready]==[0,1]
    initial=[p for p in records if p['event']=='delivery' and p['data']['view']['opening_pending']]
    assert initial and all(len(p['data']['view']['opening_cards'])==2 for p in initial)
    draw=next(p for p in records if p['event']=='action')
    assert draw['data']['automatic'] is True and draw['data']['action']['kind']=='draw'
    assert all(p['settings']['keep_cards_visible'] is False for p in records)
    assert records[-1]['settings']['next_keep_cards_visible'] is True
    assert not any('chat' in p for p in records)


@pytest.mark.parametrize('players',[2,3,6])
def test_simultaneous_ready_draws_exactly_once(players):
    from concurrent.futures import ThreadPoolExecutor
    m=HouseManager(Socket());m._launch=lambda:None
    for i in range(players):m.add_lobby_player(str(i),str(i),'human')
    m.start_game()
    with ThreadPoolExecutor(max_workers=players) as pool:
        list(pool.map(lambda pid:m.acknowledge_opening(pid,m.round_id),list(m.human_players)))
    assert m.game.revision==1 and m.game.phase=='action'
    assert not m._opening_waiting and not m._opening_active


def test_tied_result_rotates_starter_and_new_table_starts_fresh():
    from custom_game.engine import Game,full_deck
    m=HouseManager(Socket());m._launch=lambda:None
    for p in ('a','b','c'):m.add_lobby_player(p,p,'human')
    m.start_game()
    pool=full_deck();selected=[]
    for suit in ('Clubs','Hearts','Diamonds'):
        for rank in ('A','2','3','4'):
            card=next(c for c in pool if c.rank==rank and c.suit==suit);pool.remove(card);selected.append(card)
    m.game=Game(('a','b','c'),deck=selected+pool)
    finish(m);assert len(m.game.winners())==3
    m.restart_same_players();assert m.game.names==('b','c','a')
    fresh=HouseManager(Socket());fresh._launch=lambda:None
    for p in ('a','b','c'):fresh.add_lobby_player(p,p,'human')
    fresh.start_game();assert fresh.game.names==('a','b','c') and fresh.keep_cards_visible is False
