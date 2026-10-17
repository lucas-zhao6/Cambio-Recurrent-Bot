"""Replay persistence, privacy, boundaries and failure isolation."""
import json
import os
import time
import zlib
from dataclasses import asdict
import pytest
from custom_game.engine import Action, RULES_VERSION
from tests.visibility_support import manager, Client, server, errors
from web.replays import ReplayStore, ReplayRecorder, read_records


def store_at(tmp_path):
    tmp_path.chmod(0o700)
    return ReplayStore(tmp_path)


def frames(store, table='frames'):
    assert table in ('frames','ground_truth')
    return [payload for (episode,) in store.db.execute('SELECT id FROM episodes ORDER BY id')
            for _,payload in read_records(store.db,episode,table)]


def recording(tmp_path):
    m=manager()
    m.replay.store=store_at(tmp_path)
    m.replay.start()
    return m


def test_disabled_default_and_explicit_durable_configuration(monkeypatch,tmp_path):
    monkeypatch.delenv('CAMBIO_REPLAY_ENABLED',raising=False)
    assert ReplayStore.from_environment() is None
    monkeypatch.setenv('CAMBIO_REPLAY_ENABLED','1')
    monkeypatch.delenv('CAMBIO_REPLAY_DURABLE',raising=False)
    assert ReplayStore.from_environment() is None
    monkeypatch.setenv('CAMBIO_REPLAY_DURABLE','1')
    monkeypatch.setenv('CAMBIO_REPLAY_DIR',str(tmp_path))
    tmp_path.chmod(0o755)
    assert ReplayStore.from_environment() is None
    tmp_path.chmod(0o700)
    store=ReplayStore.from_environment()
    assert store.path.stat().st_mode & 0o777==0o600


def test_names_and_identifiers_never_persist_and_truth_separate(tmp_path):
    m=recording(tmp_path)
    m.set_card_visibility(False)
    m.on_human_joined('you')
    m._step(Action('draw'));m._broadcast()
    saved=frames(m.replay.store)
    assert saved[0]['event']=='start'
    assert saved[0]['data']['rules']==RULES_VERSION
    assert saved[0]['data']['source_sha256']['custom_game/engine.py']
    for f in saved:
        for obs in f.get('observations',[]):
            assert obs['names']==['Seat 1','Seat 2']
        assert 'rng_state' not in f and 'values' not in f
    text=json.dumps(saved)
    assert 'You' not in text and 'Other' not in text and m.round_id not in text
    delivery=next(f['data']['view'] for f in saved if f['event']=='delivery')
    assert delivery['opening_cards']==[]  # Isolated phase fixture bypasses opening gate.
    assert all(not c['known'] and 'rank' not in c for c in delivery['own_hand'])
    assert 'peek' not in next(f['data']['view'] for f in saved if f['event']=='delivery' and f['data']['seat']==1)
    truth=frames(m.replay.store,'ground_truth')
    assert truth[0]['deck'] and len(truth[0]['values'])==54 and truth[0]['rng_state']


def test_action_stream_replays_exactly_and_observations_are_legal(tmp_path):
    m=recording(tmp_path)
    original=m.game.clone()
    for i in range(35):
        if m.game.phase=='over': break
        obs=m.game.observation(m.game.decision_player)
        action=next((a for a in obs.legal if a.kind=='call'),obs.legal[0])
        m._step(action);m._broadcast()
    saved=frames(m.replay.store)
    for f in saved:
        if f['event']=='action':
            a=f['data']['action'];original.step(Action(a['kind'],tuple(a['args'])))
            for p, obs in enumerate(f['observations']):
                expected=json.loads(json.dumps(asdict(original.observation(p,include_history=False)),default=lambda x:sorted(x)))
                for k in expected:
                    if k not in ('names','history'): assert obs[k]==expected[k]
            assert original.hands==m.game.hands or original.revision<m.game.revision
    assert original.revision==m.game.revision and original.hands==m.game.hands
    assert m.game.phase=='over'
    assert saved[-1]['event']=='end' and saved[-1]['data']['reason']=='completed'
    assert saved[-1]['data']['scores']==list(m.game.scores())
    assert m.replay.store.db.execute('SELECT status FROM episodes').fetchone()[0]=='completed'


def test_disconnect_reconnect_invalid_requests_and_ready(tmp_path,server,monkeypatch):
    server.registry.replay_store=store_at(tmp_path)
    a,b=Client(server),Client(server)
    room=a.create('PRIVATE ALICE');b.join(room,'PRIVATE BOB')
    monkeypatch.setattr(room.manager,'_launch',lambda:None)
    a.send('start_game');a.send('join_game')
    state=room.manager.view(a.seat)
    a.send('replay_presented',round_id=state['round_id'],revision=state['revision'],peek_visible=False,interactive=True)
    a.send('replay_presented',round_id=state['round_id'],revision=state['revision'],peek_visible=False,interactive=True)
    a.act(room,payload={'kind':'PRIVATE RAW TEXT'})
    a.socket.disconnect();resumed=Client(server,http=a.http);resumed.join(room)
    saved=frames(server.registry.replay_store)
    assert sum(f['event']=='presentation_ack' for f in saved)==1
    assert any(f['event']=='rejected_action' for f in saved)
    assert [f['data']['connected'] for f in saved if f['event']=='connection'][-2:]==[False,True]
    assert 'PRIVATE' not in json.dumps(saved)
    outsider=Client(server);outsider.code=room.code
    assert errors(outsider.send('replay_presented',revision=0,peek_visible=False,interactive=True))


def test_restart_retains_partial_episode_as_interrupted(tmp_path):
    m=recording(tmp_path);path=m.replay.store.path
    m._step(Action('draw'))
    count=len(frames(m.replay.store))
    m.replay.store.db.close()
    reopened=ReplayStore(path.parent)
    assert len(frames(reopened))==count
    assert reopened.db.execute('SELECT status FROM episodes').fetchone()[0]=='interrupted'


def test_caps_retain_incomplete_data_and_pause_new_episodes(tmp_path,monkeypatch):
    import web.replays as replay
    m=recording(tmp_path)
    before=len(frames(m.replay.store))
    monkeypatch.setattr(replay,'EPISODE_BYTES',1)
    m._step(Action('draw'))
    assert m.replay.episode is None
    assert len(frames(m.replay.store))==before
    assert m.replay.store.db.execute('SELECT status FROM episodes').fetchone()[0]=='size_limit'
    m.replay.store.max_bytes=1
    assert m.replay.store.begin() is None


def test_retention_review_preserves_data_and_storage_error_doesnt_break_game(tmp_path,monkeypatch):
    m=recording(tmp_path);store=m.replay.store
    def broken(*args,**kwargs): raise OSError('PRIVATE ERROR')
    monkeypatch.setattr(store,'write',broken)
    m._step(Action('draw'))
    assert m.game.phase=='action' and m.replay.failed and not m.replay.episode
    assert store.db.execute('SELECT status FROM episodes').fetchone()[0]=='storage_error'
    with store.db:store.db.execute('UPDATE episodes SET created=?',(time.time()-31*86400,))
    store.maintenance()
    assert frames(store) and store.review_due==1
    assert store.begin() is None
    assert store.db.execute('SELECT COUNT(*) FROM ground_truth').fetchone()[0]>0


def test_bot_only_games_not_recorded_and_room_close_boundary(tmp_path,server,monkeypatch):
    server.registry.replay_store=store_at(tmp_path)
    a=Client(server);room=a.create()
    a.send('add_player',name='BOT PRIVATE',type='balanced')
    monkeypatch.setattr(room.manager,'_launch',lambda:None)
    a.send('start_game')
    server.registry.close(room,'host_ended')
    assert frames(server.registry.replay_store)[-1]['data']['reason']=='room_closed'
    from web.house_manager import HouseManager
    from tests.visibility_support import Socket
    bots=HouseManager(Socket());bots._launch=lambda:None
    bots.replay.store=server.registry.replay_store
    bots.add_lobby_player('one','Bot One','balanced');bots.add_lobby_player('two','Bot Two','balanced')
    bots.start_game()
    assert bots.replay.episode is None


@pytest.mark.parametrize('draw,kind,args', [('7C','peek',(0,2)),('8C','peek',(0,0)),
    ('9C','peek',(1,3)),('10C','peek',(1,0)),('KC','king_peek',(2,1,3))])
def test_recorded_private_peeks_match_only_actor_delivery(tmp_path,draw,kind,args):
    from tests.visibility_support import arranged
    m=manager();m.game=arranged(draw=draw)
    m.replay.store=store_at(tmp_path);m.replay.start();m.set_card_visibility(False)
    m._step(Action('draw'));m._broadcast();m._step(Action('discard'));m._broadcast()
    m._step(Action(kind,args));m._broadcast()
    saved=frames(m.replay.store)
    actor=[f['data']['view'] for f in saved if f['event']=='delivery' and f['data']['seat']==0][-1]
    opponent=[f['data']['view'] for f in saved if f['event']=='delivery' and f['data']['seat']==1][-1]
    assert 'peek' in actor and 'peek' not in opponent
    assert all('rank' not in c for c in actor['own_hand'])
    assert not any('peeked at' in line and ': ' in line for line in actor['log'])
    for c in actor['peek']:assert c['card']==str(m.game.observation(0).at(c['owner'],c['position']))


def test_temporary_bot_actions_labelled_and_client_cannot_get_ground_truth(tmp_path,server,monkeypatch):
    server.registry.replay_store=store_at(tmp_path)
    a,b=Client(server),Client(server);room=a.create();b.join(room)
    monkeypatch.setattr(room.manager,'_launch',lambda:None)
    a.send('start_game');b.socket.disconnect()
    m=room.manager
    m.acknowledge_opening(a.seat,m.round_id)
    # Simulate authorized recovery control; unchanged transport tests cover grace.
    m.cover_disconnected_player(b.seat)
    while m.game.decision_player!=1:
        m._step(m.game.observation(m.game.decision_player).legal[0]);m._broadcast()
    m._step(m.game.observation(1).legal[0]);m._broadcast()
    records=frames(m.replay.store)
    assert records[-1]['event'] in ('action','delivery')
    assert any(f['event']=='action' and f['data']['controller']=='temporary_bot' for f in records)
    assert all('ground_truth' not in json.dumps(msg) and 'rng_state' not in json.dumps(msg) for msg in a.received())
    for path in ('/replays','/replays.sqlite3','/static/replays.sqlite3'):
        assert a.http.get(path).status_code==404


def test_late_presentation_ack_for_queued_frame_retained(tmp_path):
    m=recording(tmp_path);m.on_human_joined('you')
    before=m.view('you')['revision'];m._step(Action('draw'));m._broadcast()
    m.replay.ready('you',before,False,True)
    assert frames(m.replay.store)[-1]['event']=='presentation_ack'
    m.replay.ready('you',999999,False,True)
    assert len([f for f in frames(m.replay.store) if f['event']=='presentation_ack'])==1


def test_export_completed_gzip_separate_truth_no_mutation(tmp_path):
    import gzip
    from web.replays import export_replays
    data=tmp_path/'store';data.mkdir(mode=0o700)
    m=recording(data)
    while m.game.phase!='over':
        obs=m.game.observation(m.game.decision_player)
        m._step(next((a for a in obs.legal if a.kind=='call'),obs.legal[0]));m._broadcast()
    before=len(frames(m.replay.store))
    assert export_replays(data,tmp_path/'export')==1
    files=list((tmp_path/'export').glob('*.gz'))
    assert len(files)==1 and '.frames.' in files[0].name
    with gzip.open(files[0],'rt') as f: rows=[json.loads(line) for line in f]
    assert rows[-1]['payload']['event']=='end'
    assert all('rng_state' not in row['payload'] for row in rows)
    assert len(frames(m.replay.store))==before
    assert export_replays(data,tmp_path/'truth-export',True)==1
    assert len(list((tmp_path/'truth-export').glob('*.gz')))==2
    # Exporting during an active second episode cannot relabel or export it.
    m.start_game()
    assert export_replays(data,tmp_path/'while-active')==1
    assert m.replay.store.db.execute("SELECT COUNT(*) FROM episodes WHERE status='active'").fetchone()[0]==1


def completed_spool(tmp_path, monkeypatch):
    """Only synthetic frames; deliberately defer normal automatic compaction."""
    store=store_at(tmp_path)
    monkeypatch.setattr(store,'try_compact',lambda episode:None)
    episode=store.begin()
    for seq in range(120):
        store.write(episode,seq,{'seq':seq,'history':['synthetic repeat '+str(i) for i in range(100)]},
                    {'rng':['synthetic state '+str(i) for i in range(100)]},
                    status='completed' if seq==119 else None)
    return store,episode


def test_compaction_is_lossless_separate_and_reclaims_disk(tmp_path,monkeypatch):
    store,episode=completed_spool(tmp_path,monkeypatch)
    before={stream:list(read_records(store.db,episode,stream)) for stream in ('frames','ground_truth')}
    size_before=store.path.stat().st_size
    payload_before=store.db.execute('SELECT bytes FROM episodes').fetchone()[0]
    store.compact(episode)
    assert store.db.execute('SELECT COUNT(*) FROM archives').fetchone()[0]==2
    assert store.db.execute('SELECT COUNT(*) FROM frames').fetchone()[0]==0
    assert store.db.execute('SELECT COUNT(*) FROM ground_truth').fetchone()[0]==0
    assert store.db.execute('SELECT bytes FROM episodes').fetchone()[0] < payload_before/4
    assert store.path.stat().st_size < size_before/2
    assert not store.path.with_name(store.path.name+'-wal').exists()
    assert not store.path.with_name(store.path.name+'-journal').exists()
    for stream,records in before.items():assert list(read_records(store.db,episode,stream))==records
    size_after=store.path.stat().st_size
    store.compact(episode)
    assert store.path.stat().st_size==size_after
    store.db.close()
    reopened=ReplayStore(tmp_path)
    for stream,records in before.items():assert list(read_records(reopened.db,episode,stream))==records


def test_compaction_failure_rolls_back_and_retries(tmp_path,monkeypatch):
    store,episode=completed_spool(tmp_path,monkeypatch)
    before=frames(store);hidden=frames(store,'ground_truth')
    store.db.execute("CREATE TRIGGER fail_compact BEFORE DELETE ON ground_truth BEGIN SELECT RAISE(ABORT,'synthetic failure'); END")
    with pytest.raises(Exception):store.compact(episode)
    assert store.db.execute('SELECT COUNT(*) FROM archives').fetchone()[0]==0
    assert frames(store)==before and frames(store,'ground_truth')==hidden
    store.db.execute('DROP TRIGGER fail_compact')
    store.compact(episode)
    assert frames(store)==before and frames(store,'ground_truth')==hidden


def test_process_exit_mid_compaction_recovers_complete_spool(tmp_path,monkeypatch):
    import subprocess,sys,sqlite3
    store,episode=completed_spool(tmp_path,monkeypatch)
    before=frames(store);hidden=frames(store,'ground_truth')
    store.db.close()
    # Exit normally with a chosen nonzero code during a transaction, not a native
    # crash signal; all data is synthetic and no server process is touched.
    code='''
import os,sys
from web.replays import ReplayStore
ReplayStore.maintenance=lambda self:None
store=ReplayStore(sys.argv[1])
def stop(sql):
    if sql.startswith('DELETE FROM ground_truth'):os._exit(73)
store.db.set_trace_callback(stop)
store.compact(sys.argv[2])
'''
    result=subprocess.run([sys.executable,'-c',code,str(tmp_path),episode],capture_output=True)
    assert result.returncode==73,result.stderr.decode()
    db=sqlite3.connect(tmp_path/'replays.sqlite3')
    assert db.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
    assert db.execute('SELECT COUNT(*) FROM archives').fetchone()[0]==0
    assert [p for _,p in read_records(db,episode,'frames')]==before
    assert [p for _,p in read_records(db,episode,'ground_truth')]==hidden
    db.close()
    # Normal startup retries the completed spool, retaining all records.
    recovered=ReplayStore(tmp_path)
    assert recovered.db.execute('SELECT COUNT(*) FROM archives').fetchone()[0]==2
    assert frames(recovered)==before and frames(recovered,'ground_truth')==hidden


def test_archive_corruption_fails_closed_without_exporting_payloads(tmp_path,monkeypatch):
    store,episode=completed_spool(tmp_path,monkeypatch);store.compact(episode)
    with store.db:store.db.execute("UPDATE archives SET sha256='bad' WHERE stream='frames'")
    with pytest.raises(ValueError):list(read_records(store.db,episode,'frames'))


def test_configurable_payload_cap_and_existing_spool_migration(tmp_path,monkeypatch):
    import sqlite3
    monkeypatch.setenv('CAMBIO_REPLAY_ENABLED','1');monkeypatch.setenv('CAMBIO_REPLAY_DURABLE','1')
    monkeypatch.setenv('CAMBIO_REPLAY_DIR',str(tmp_path));monkeypatch.setenv('CAMBIO_REPLAY_MAX_MIB','512')
    tmp_path.chmod(0o700)
    db=sqlite3.connect(tmp_path/'replays.sqlite3')
    db.execute('CREATE TABLE preserved (value TEXT)');db.execute("INSERT INTO preserved VALUES ('synthetic')");db.commit();db.close()
    store=ReplayStore.from_environment()
    assert store.max_bytes==512*1024*1024 and store.file_ceiling==768*1024*1024
    assert store.db.execute('SELECT value FROM preserved').fetchone()[0]=='synthetic'
    assert store.db.execute('PRAGMA auto_vacuum').fetchone()[0]==1
    store.db.close()
    monkeypatch.setenv('CAMBIO_REPLAY_MAX_MIB','999999')
    assert ReplayStore.from_environment() is None
