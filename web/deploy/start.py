"""Initialize an approved mounted replay directory, then serve as the app user."""
import logging
import os
from pathlib import Path

APP_UID = APP_GID = 10001


def prepare_storage():
    """Railway mounts volumes as root; never initialize an ephemeral fallback."""
    mount = Path(os.environ.get('RAILWAY_VOLUME_MOUNT_PATH', '/data'))
    target = Path(os.environ.get('CAMBIO_REPLAY_DIR', ''))
    if (not mount.is_absolute() or mount.is_symlink() or not mount.is_mount()
            or not target.is_absolute() or target.parent != mount
            or target.name != 'cambio-replays' or target.is_symlink()):
        raise ValueError('Expected a mounted volume and its private cambio-replays directory')
    target.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(target, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fchown(fd, APP_UID, APP_GID)
        os.fchmod(fd, 0o700)
    finally:
        os.close(fd)


def main():
    if os.getuid() == 0:
        if os.environ.get('CAMBIO_REPLAY_ENABLED') == '1':
            try:
                if os.environ.get('CAMBIO_REPLAY_DURABLE') != '1':
                    raise ValueError('Persistent mount has not been approved')
                prepare_storage()
            except (OSError, ValueError):
                logging.error('Replay recording DISABLED: mounted storage setup failed')
                os.environ['CAMBIO_REPLAY_ENABLED'] = '0'
        os.setgroups([])
        os.setgid(APP_GID)
        os.setuid(APP_UID)
    if os.environ.get('CAMBIO_REPLAY_VERIFY') == '1':
        from web.deploy.verify_storage import verify
        verify()
    os.execvp('gunicorn', ['gunicorn', '-c', 'web/deploy/railway_gunicorn.py', 'web.deploy.wsgi:app'])


if __name__ == '__main__':
    main()
