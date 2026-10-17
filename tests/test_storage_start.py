"""Mounted storage initialization must never leave the game server running as root."""
import os
from pathlib import Path
import pytest
from web.deploy import start


def test_unmounted_storage_is_not_created(tmp_path,monkeypatch):
    target=tmp_path/'cambio-replays'
    monkeypatch.setenv('RAILWAY_VOLUME_MOUNT_PATH',str(tmp_path))
    monkeypatch.setenv('CAMBIO_REPLAY_DIR',str(target))
    with pytest.raises(ValueError):start.prepare_storage()
    assert not target.exists()


def test_symlink_storage_is_rejected(tmp_path,monkeypatch):
    private=tmp_path/'private';private.mkdir()
    target=tmp_path/'cambio-replays';target.symlink_to(private)
    monkeypatch.setenv('RAILWAY_VOLUME_MOUNT_PATH',str(tmp_path))
    monkeypatch.setenv('CAMBIO_REPLAY_DIR',str(target))
    monkeypatch.setattr(Path,'is_mount',lambda self:True)
    with pytest.raises(ValueError):start.prepare_storage()


@pytest.mark.parametrize('setup_works',[True,False])
def test_root_bootstrap_drops_privileges_and_disables_failed_recording(monkeypatch,setup_works):
    calls=[]
    monkeypatch.setenv('CAMBIO_REPLAY_ENABLED','1')
    monkeypatch.setenv('CAMBIO_REPLAY_DURABLE','1')
    monkeypatch.setattr(os,'getuid',lambda:0)
    def setup():
        calls.append('setup')
        if not setup_works:raise OSError('not mounted')
    monkeypatch.setattr(start,'prepare_storage',setup)
    for name in ('setgroups','setgid','setuid'):
        monkeypatch.setattr(os,name,lambda arg,name=name:calls.append((name,arg)))
    monkeypatch.setattr(os,'execvp',lambda binary,args:calls.append((binary,args)))
    start.main()
    assert calls[:4]==['setup',('setgroups',[]),('setgid',10001),('setuid',10001)]
    assert calls[4][0]=='gunicorn'
    assert os.environ['CAMBIO_REPLAY_ENABLED']==('1' if setup_works else '0')


def test_synthetic_replay_survives_reopen_and_is_excluded_from_export(tmp_path,monkeypatch,caplog):
    import json,sqlite3
    from web.deploy.verify_storage import verify
    from web.replays import export_replays
    tmp_path.chmod(0o700)
    monkeypatch.setenv('CAMBIO_REPLAY_ENABLED','1')
    monkeypatch.setenv('CAMBIO_REPLAY_DURABLE','1')
    monkeypatch.setenv('CAMBIO_REPLAY_DIR',str(tmp_path))
    verify();marker=tmp_path/'synthetic-verification.json';before=marker.read_bytes()
    saved=json.loads(before)
    assert saved['synthetic'] and saved['records']>10
    db=sqlite3.connect(tmp_path/'replays.sqlite3')
    assert db.execute('SELECT status FROM episodes WHERE id=?',(saved['episode'],)).fetchone()[0]=='synthetic'
    assert db.execute('SELECT COUNT(*) FROM archives').fetchone()[0]==2
    verify();assert marker.read_bytes()==before
    assert 'SYNTHETIC_REPLAY_PERSISTENCE_VERIFIED' in caplog.text
    out=tmp_path/'export';export_replays(tmp_path,out)
    assert not list(out.glob('*.jsonl.gz'))
    with db:db.execute('DELETE FROM archives WHERE episode=?',(saved['episode'],))
    with pytest.raises(ValueError):verify()
    db.close()
