"""Server-only replay collection. No web read/export route.

One process owns SQLite on an explicitly provisioned durable filesystem. Payloads
contain episode-local seats, never browser identity, room codes, names or chat.
"""
from dataclasses import asdict
import hashlib
import gzip
import io
import json
import logging
import os
from pathlib import Path
from functools import lru_cache
import sqlite3
import threading
import time
import uuid
import zlib

from custom_game.engine import RULES_VERSION
from web.student_policy import BOT_TYPE as STUDENT_TYPE, CHECKPOINT_SHA256

SCHEMA = 'cambio-replay-v1'
ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 128 * 1024 * 1024
EPISODE_BYTES = 8 * 1024 * 1024
REVIEW_SECONDS = 30 * 86400


def encode(value):
    return json.dumps(value, separators=(',', ':'), sort_keys=True,
                      default=lambda x: sorted(x) if isinstance(x, (set, frozenset)) else asdict(x))


@lru_cache(maxsize=1)
def source_hashes():
    sources = sorted({*ROOT.glob('custom_game/*.py'),
                      *ROOT.glob('custom_game/timing/*.py'), *ROOT.glob('custom_game/timing/*.so'), *ROOT.glob('agents/*.py'),
                      *ROOT.glob('distillation/*.py'), *ROOT.glob('web/*.py'),
                      *ROOT.glob('web/static/js/*.js'), *ROOT.glob('web/static/embed/*.js')})
    return {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest() for p in sources}


STREAMS = ('frames', 'ground_truth')


def archive_lines(blob, expected_hash, expected_count):
    """Verify the complete compressed stream before yielding any records."""
    digest = hashlib.sha256()
    count = 0
    with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
        for line in stream:
            digest.update(line); count += 1
    if digest.hexdigest() != expected_hash or count != expected_count:
        raise ValueError('Replay archive integrity check failed')
    with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
        for line in stream: yield json.loads(line)


def read_records(db, episode, stream):
    """Common reader for active spools and losslessly compacted episodes."""
    if stream not in STREAMS: raise ValueError('Unknown replay stream')
    row = db.execute('SELECT payload,sha256,records FROM archives WHERE episode=? AND stream=?',
                     (episode,stream)).fetchone()
    if row:
        for item in archive_lines(*row): yield item['seq'], item['payload']
    else:
        for seq,blob in db.execute(f'SELECT seq,payload FROM {stream} WHERE episode=? ORDER BY seq',(episode,)):
            yield seq,json.loads(zlib.decompress(blob))


class ReplayStore:
    """Bounded transactional local storage; disabled unless explicitly configured."""
    def __init__(self, directory, *, max_bytes=None):
        directory = Path(directory)
        if not directory.is_absolute() or not directory.is_dir() or directory.is_symlink():
            raise ValueError('Replay storage requires an existing absolute private directory.')
        directory = directory.resolve(strict=True)
        if directory == ROOT or ROOT in directory.parents:
            raise ValueError('Replay storage must be outside the application/public tree.')
        if directory.stat().st_mode & 0o077:
            raise ValueError('Replay directory must be private (mode 0700).')
        self.path = directory / 'replays.sqlite3'
        if self.path.is_symlink(): raise ValueError('Replay database cannot be a symlink.')
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600)
        os.close(fd)
        os.chmod(self.path, 0o600)
        self.max_bytes = MAX_BYTES if max_bytes is None else max_bytes
        if not 32*1024*1024 <= self.max_bytes <= 4096*1024*1024:
            raise ValueError('Replay capacity must be between 32 and 4096 MiB')
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, check_same_thread=False, timeout=2)
        # FULL auto-vacuum returns freed spool pages at the same atomic commit.
        # Existing v1 spools migrate losslessly; no individual replay is removed.
        if self.db.execute('PRAGMA auto_vacuum').fetchone()[0] != 1:
            self.db.execute('PRAGMA auto_vacuum=FULL')
            self.db.execute('VACUUM')
        self.db.execute('PRAGMA foreign_keys=ON')
        self.db.execute('PRAGMA journal_mode=DELETE')
        self.db.execute('PRAGMA synchronous=FULL')
        self.db.execute('PRAGMA secure_delete=ON')
        page_size = self.db.execute('PRAGMA page_size').fetchone()[0]
        self.file_ceiling = self.max_bytes + max(64*1024*1024,self.max_bytes//2)
        self.db.execute(f'PRAGMA max_page_count={self.file_ceiling//page_size}')
        self.db.executescript('''
            CREATE TABLE IF NOT EXISTS episodes (
              id TEXT PRIMARY KEY, created REAL NOT NULL, status TEXT NOT NULL,
              bytes INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS frames (
              episode TEXT REFERENCES episodes(id) ON DELETE CASCADE,
              seq INTEGER, payload BLOB NOT NULL, PRIMARY KEY(episode, seq));
            CREATE TABLE IF NOT EXISTS ground_truth (
              episode TEXT REFERENCES episodes(id) ON DELETE CASCADE,
              seq INTEGER, payload BLOB NOT NULL, PRIMARY KEY(episode, seq));
            CREATE TABLE IF NOT EXISTS archives (
              episode TEXT REFERENCES episodes(id) ON DELETE CASCADE,
              stream TEXT CHECK(stream IN ('frames','ground_truth')),
              codec TEXT NOT NULL, payload BLOB NOT NULL, sha256 TEXT NOT NULL,
              records INTEGER NOT NULL, PRIMARY KEY(episode,stream));
        ''')
        # A restart cannot resume an in-memory table. Preserve its partial episode
        # explicitly as interrupted, never label it as a completed training game.
        with self.db:
            self.db.execute("UPDATE episodes SET status='interrupted' WHERE status='active'")
        self.review_due = 0
        self.maintenance()

    @classmethod
    def from_environment(cls):
        if os.environ.get('CAMBIO_REPLAY_ENABLED') != '1': return None
        try:
            # Operator acknowledgement prevents accidental ephemeral-disk use.
            if os.environ.get('CAMBIO_REPLAY_DURABLE') != '1':
                raise ValueError('Durable storage not verified')
            limit = int(os.environ.get('CAMBIO_REPLAY_MAX_MIB', '128')) * 1024 * 1024
            return cls(os.environ.get('CAMBIO_REPLAY_DIR', ''), max_bytes=limit)
        except (OSError, ValueError, sqlite3.Error):
            logging.getLogger(__name__).error('Replay recording DISABLED: private durable storage unavailable; gameplay remains available')
            return None

    def maintenance(self):
        # Never silently erase retained games. At 30 days, pause new collection
        # pending an operator retention review/export. Existing data stays intact.
        with self.lock:
            count = self.db.execute('SELECT COUNT(*) FROM episodes WHERE created < ?',
                                    (time.time()-REVIEW_SECONDS,)).fetchone()[0]
            if count and count != self.review_due:
                logging.getLogger(__name__).warning('Replay recording PAUSED: %d episodes need 30-day retention review; no data deleted', count)
            self.review_due = count
            pending = [r[0] for r in self.db.execute("SELECT id FROM episodes WHERE status='completed' AND id NOT IN (SELECT episode FROM archives)")]
            for episode in pending: self.try_compact(episode)

    def begin(self):
        self.maintenance()
        episode = uuid.uuid4().hex
        with self.lock, self.db:
            total, count = self.db.execute('SELECT COALESCE(SUM(bytes),0), COUNT(*) FROM episodes').fetchone()
            if self.review_due: return None  # maintenance already explains retention pause.
            if total >= self.max_bytes-EPISODE_BYTES or count >= 5000:
                logging.getLogger(__name__).warning(
                    'Replay recording PAUSED: %d/%d payload bytes, %d/5000 episodes; an 8 MiB new-game reserve is required; retained data unchanged',
                    total,self.max_bytes,count)
                return None
            self.db.execute('INSERT INTO episodes VALUES (?, ?, ?, 0)', (episode, time.time(), 'active'))
        return episode

    def write(self, episode, seq, payload, truth=None, status=None):
        body = zlib.compress(encode(payload).encode(), level=6)
        hidden = zlib.compress(encode(truth).encode(), level=6) if truth is not None else None
        size = len(body) + (len(hidden) if hidden else 0)
        with self.lock, self.db:
            row = self.db.execute('SELECT bytes,status FROM episodes WHERE id=?', (episode,)).fetchone()
            if not row or row[1] != 'active': return False
            total = self.db.execute('SELECT COALESCE(SUM(bytes),0) FROM episodes').fetchone()[0]
            if row[0] + size > EPISODE_BYTES or total + size > self.max_bytes:
                self.db.execute("UPDATE episodes SET status='size_limit' WHERE id=?", (episode,))
                logging.getLogger(__name__).warning('Replay episode stopped at size limit; retained as incomplete')
                return False
            self.db.execute('INSERT INTO frames VALUES (?, ?, ?)', (episode, seq, body))
            if hidden: self.db.execute('INSERT INTO ground_truth VALUES (?, ?, ?)', (episode, seq, hidden))
            self.db.execute('UPDATE episodes SET bytes=bytes+?, status=COALESCE(?,status) WHERE id=?', (size,status,episode))
        if status == 'completed': self.try_compact(episode)
        return True

    def _pack(self, episode, stream):
        compressor = zlib.compressobj(level=6, wbits=31)  # Whole-stream gzip.
        chunks, digest, count = [], hashlib.sha256(), 0
        for seq,blob in self.db.execute(f'SELECT seq,payload FROM {stream} WHERE episode=? ORDER BY seq',(episode,)):
            line = b'{"seq":' + str(seq).encode() + b',"payload":' + zlib.decompress(blob) + b'}\n'
            digest.update(line); count += 1
            chunks.append(compressor.compress(line))
        chunks.append(compressor.flush())
        packed = b''.join(chunks)
        # Validate gzip/CRC, exact uncompressed bytes, and row count before commit.
        for _ in archive_lines(packed,digest.hexdigest(),count): pass
        return packed,digest.hexdigest(),count

    def compact(self, episode):
        with self.lock:
            row = self.db.execute('SELECT status,bytes FROM episodes WHERE id=?',(episode,)).fetchone()
            if not row or row[0] != 'completed': return
            if self.db.execute('SELECT 1 FROM archives WHERE episode=?',(episode,)).fetchone(): return
            packed = {stream:self._pack(episode,stream) for stream in STREAMS}
            size = sum(len(item[0]) for item in packed.values())
            # A tiny episode may not benefit; leave its durable spool unchanged.
            if size >= row[1]: return
            with self.db:
                for stream,(blob,digest,count) in packed.items():
                    self.db.execute('INSERT INTO archives VALUES (?,?,?,?,?,?)',
                                    (episode,stream,'gzip-jsonl-v1',blob,digest,count))
                # Archive insertion, lossless representation replacement, byte
                # accounting and free-page reclamation are ONE SQLite transaction.
                self.db.execute('DELETE FROM frames WHERE episode=?',(episode,))
                self.db.execute('DELETE FROM ground_truth WHERE episode=?',(episode,))
                self.db.execute('UPDATE episodes SET bytes=? WHERE id=?',(size,episode))

    def try_compact(self, episode):
        try: self.compact(episode)
        except Exception:
            # Completed spool is already committed. Maintenance/startup retries;
            # a compression or disk failure never destroys the only copy.
            logging.getLogger(__name__).warning('Replay compaction deferred; durable episode retained for retry')


class ReplayRecorder:
    def __init__(self, manager, store=None):
        self.manager, self.store = manager, store
        self.episode = None
        self.seq = 0
        self.started = 0
        self.shadow = None
        self.presented = set()
        self.last_delivery = {}
        self.delivered = set()
        self.failed = False

    @property
    def available(self): return self.store is not None and not self.failed

    def start(self):
        self.finish('abandoned')
        humans = set(self.manager.human_players)
        if not self.available or not humans: return
        try:
            self.episode = self.store.begin()
            if not self.episode: return
            self.seq, self.started = 0, time.monotonic()
            self.presented.clear(); self.last_delivery.clear(); self.delivered.clear()
            self.shadow = self.manager.game.clone()
            self.shadow.names = tuple(f'Seat {i+1}' for i in range(len(self.shadow.names)))
            self.record('start', {
                'schema': SCHEMA, 'rules': RULES_VERSION, 'deck': 'standard-54-v1',
                'action_schema': 'custom-game-action-v3-public-snap-attempts',
                'source_sha256': source_hashes(),
                'checkpoint_sha256': CHECKPOINT_SHA256 if any(p['type'] == STUDENT_TYPE for p in self.manager.lobby_players.values()) else None,
                'seats': [{'seat': i, 'kind': p['type']} for i,p in enumerate(self.manager.lobby_players.values())],
                'timing': 'server-monotonic-ms; browser readiness is untrusted; draw is automatic',
                'peek_ms': 3500, 'opening_gate':'all-humans-ready-v1', 'bot_input_history': False,
                'compression': 'active:zlib-per-frame-v1; completed:gzip-jsonl-v1',
            }, snapshot=True)
        except Exception: self.fail()

    def fail(self):
        # No exception text: storage failures must never print private payloads.
        logging.getLogger(__name__).error('Replay collection stopped: storage or serialization failure')
        self.failed = True
        # Preserve data as incomplete; an inaccessible store is quarantined by
        # startup's interrupted status before any later offline export.
        if self.episode:
            try:
                with self.store.lock, self.store.db:
                    self.store.db.execute("UPDATE episodes SET status='storage_error' WHERE id=?", (self.episode,))
            except Exception: pass
        self.episode = None
        self.shadow = None

    def record(self, kind, data=None, *, snapshot=False, status=None):
        if not self.episode: return
        try:
            m, g = self.manager, self.manager.game
            payload = {'event': kind, 'ms': round((time.monotonic()-self.started)*1000,3),
                       'engine_revision': g.revision, 'data': data or {},
                       'settings': {'keep_cards_visible': m.keep_cards_visible, 'next_keep_cards_visible':m.next_keep_cards_visible,
                                    'opening_gate':m._opening_active, 'quick_bots': m.quick_bots,
                                    'covered_seats': [m.human_players[p] for p in m.covered_players]}}
            truth = None
            if snapshot:
                # Shadow uses only pseudonyms; exact permitted history is generated
                # by the unchanged engine, avoiding unsafe free-text name replacement.
                payload['observations'] = [asdict(self.shadow.observation(p)) for p in range(len(g.names))]
                truth = {key: getattr(g,key) for key in ('hands','deck','discard','held','values','known',
                         'next_token','phase','actor','decision_player','king_targets','snap_queue',
                         'caller','remaining','turn','revision','public_revision')}
                truth['rng_state'] = g.rng.getstate()
            if not self.store.write(self.episode,self.seq,payload,truth,status):
                self.episode = None; self.shadow = None
            self.seq += 1
        except Exception: self.fail()

    def step(self, action, player, *, automatic=None):
        if not self.episode: return
        try:
            self.shadow.step(action)
            pid = next((pid for pid,p in self.manager.human_players.items() if p==player), None)
            controller = ('temporary_bot' if pid in self.manager.covered_players else
                          'human' if pid else 'bot')
            self.record('action', {'seat':player, 'action':asdict(action), 'controller':controller,
                        'decision_engine_revision':self.manager.game.revision-1,
                        'automatic':(controller=='human' and action.kind=='draw') if automatic is None else automatic,
                        **({'snap_result':self.shadow.last_snap} if action.kind=='snap' and action.args else {})}, snapshot=True)
        except Exception: self.fail()

    def delivery(self, seat, state):
        if not self.episode: return
        player = self.manager.human_players[seat]
        # Explicit allowlist: never persist player names, room/round/seat tokens,
        # arbitrary request data, chat, IPs, cookies, or browser metadata.
        fields = ('your_index','own_hand','discard_top','deck_count','is_your_turn','cambio_called',
                  'keep_cards_visible','phase','legal','snap_targets','snap_event','king_targets','held','revision','peek','scores','opening_pending','opening_cards')
        safe = {k:state[k] for k in fields if k in state}
        safe['opponents'] = [{k:p[k] for k in ('index','hand_size','cards')} for p in state['opponents']]
        safe['log'] = (list(self.shadow.history(player)) if self.manager.keep_cards_visible or self.shadow.phase=='over' else
                       [f'Turn {t} · {public}' for t,public,_,_ in self.shadow.events if not public.endswith(' passed the snap opportunity.')])
        # Deduplicate repeated presence/reconnect broadcasts only when identical.
        key = encode(safe)
        if self.last_delivery.get(player) == key: return
        self.last_delivery[player] = key
        self.delivered.add((player,state['revision']))
        self.record('delivery', {'seat':player, 'view':safe, 'semantics':'server-send-not-proof-of-display'})

    def connection(self, seat, connected):
        player = self.manager.human_players.get(seat)
        if player is None: return
        self.last_delivery.pop(player, None)
        self.presented = {key for key in self.presented if key[0] != player}
        self.record('connection', {'seat':player, 'connected':connected})

    def ready(self, seat, revision, peek, interactive):
        if not self.episode or type(revision) is not int or type(peek) is not bool or type(interactive) is not bool: return
        p = self.manager.human_players.get(seat)
        if p is None: return
        if (p,revision) not in self.delivered: return
        key = (p, revision, peek, interactive)
        if key in self.presented: return
        self.presented.add(key)
        self.record('presentation_ack', {'seat':p, 'revision':revision, 'peek_visible':peek,
                                       'interactive':interactive, 'untrusted_client_report':True})

    def finish(self, reason):
        if not self.episode: return
        g = self.manager.game
        result = {'reason':reason}
        if reason=='completed': result.update(scores=g.scores(), winners=g.winners())
        self.record('end', result, status=reason)
        self.episode = None
        self.shadow = None


def export_replays(directory, destination, include_ground_truth=False):
    """Offline local export from a consistent read-only SQLite snapshot.

    Active/incomplete episodes are intentionally excluded. No upload, training,
    deletion, browser endpoint, or mutation of the live store is performed.
    """
    directory, destination = Path(directory).resolve(), Path(destination).resolve()
    if destination == ROOT or ROOT in destination.parents:
        raise ValueError('Export outside the application/public tree.')
    destination.mkdir(mode=0o700, parents=True, exist_ok=True)
    if destination.stat().st_mode & 0o077: raise ValueError('Export directory must be private (0700).')
    source = sqlite3.connect((directory / 'replays.sqlite3').as_uri() + '?mode=ro', uri=True)
    snapshot = sqlite3.connect(':memory:')
    try:
        source.backup(snapshot)
        ids = [r[0] for r in snapshot.execute("SELECT id FROM episodes WHERE status='completed' ORDER BY created")]
        tables = ['frames'] + (['ground_truth'] if include_ground_truth else [])
        for episode in ids:
            for table in tables:
                # Opaque generated IDs only; even corrupted input cannot escape.
                if len(episode)!=32 or any(c not in '0123456789abcdef' for c in episode):
                    raise ValueError('Invalid episode identifier')
                target = destination / f'{episode}.{table}.jsonl.gz'
                if target.exists(): raise ValueError('Export already exists; use a fresh private destination.')
                temp = destination / (target.name + '.partial')
                fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    with os.fdopen(fd,'wb') as raw:
                        with gzip.GzipFile(fileobj=raw, mode='wb', mtime=0) as compressed:
                            for seq,payload in read_records(snapshot,episode,table):
                                row = {'schema':SCHEMA, 'episode':episode, 'seq':seq, 'payload':payload}
                                compressed.write((encode(row)+'\n').encode())
                        raw.flush(); os.fsync(raw.fileno())
                    os.rename(temp,target)
                    dirfd = os.open(destination,os.O_RDONLY)
                    try: os.fsync(dirfd)
                    finally: os.close(dirfd)
                except Exception:
                    temp.unlink(missing_ok=True)
                    raise
        return len(ids)
    finally:
        source.close(); snapshot.close()


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Private local replay export; never uploads or trains.')
    parser.add_argument('--directory', required=True, help='Existing private replay store directory')
    parser.add_argument('--export', required=True, help='New private export directory outside the app')
    parser.add_argument('--include-ground-truth', action='store_true', help='Export separate hidden-state files (never policy inputs)')
    args = parser.parse_args()
    print(f'Exported {export_replays(args.directory,args.export,args.include_ground_truth)} completed episodes; source data retained.')
