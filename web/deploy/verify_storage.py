"""Explicit operator-only synthetic replay probe, never a public endpoint."""
import hashlib
import json
import logging
import os
from pathlib import Path
from web.replays import ReplayStore, read_records, encode


def digest(store, episode):
    sha=hashlib.sha256();count=0
    for stream in ('frames','ground_truth'):
        for seq,payload in read_records(store.db,episode,stream):
            sha.update(encode([stream,seq,payload]).encode());count+=1
    return sha.hexdigest(),count


def verify():
    store=ReplayStore.from_environment()
    if store is None:raise RuntimeError('Replay verification requires enabled durable storage')
    path=store.path.parent/'synthetic-verification.json'
    if path.is_symlink():raise ValueError('Invalid verification marker')
    try:
        if path.exists():
            saved=json.loads(path.read_text())
            actual,count=digest(store,saved['episode'])
            if actual!=saved['sha256'] or count!=saved['records'] or not count:
                raise ValueError('Synthetic replay did not survive intact')
            logging.warning('SYNTHETIC_REPLAY_PERSISTENCE_VERIFIED episode=%s sha256=%s records=%d',saved['episode'],actual,count)
            return
        from web.house_manager import HouseManager
        class Transport:
            def emit(self,*args,**kwargs):pass
        manager=HouseManager(Transport());manager._launch=lambda:None
        manager.replay.store=store
        for seat in ('synthetic-a','synthetic-b'):
            manager.add_lobby_player(seat,seat,'human')
        manager.start_game();episode=manager.replay.episode
        if not episode:raise RuntimeError('Synthetic recording did not start')
        manager.replay.record('synthetic_verification',{'synthetic':True,'purpose':'deployment-persistence-check','exclude_from_training':True})
        for seat in list(manager.human_players):manager.acknowledge_opening(seat,manager.round_id)
        for _ in range(1000):
            if manager.game.phase=='over':break
            obs=manager.game.observation(manager.game.decision_player)
            manager._step(next((a for a in obs.legal if a.kind=='call'),obs.legal[0]))
        if manager.game.phase!='over':raise RuntimeError('Synthetic game failed to finish')
        manager.replay.finish('completed')
        # Retain the full replay, explicitly outside the completed-human export.
        with store.db:store.db.execute("UPDATE episodes SET status='synthetic' WHERE id=?",(episode,))
        sha,count=digest(store,episode)
        saved={'synthetic':True,'episode':episode,'sha256':sha,'records':count}
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'w') as f:
            json.dump(saved,f);f.flush();os.fsync(f.fileno())
        logging.warning('SYNTHETIC_REPLAY_CREATED episode=%s sha256=%s records=%d',episode,sha,count)
    finally:store.db.close()
