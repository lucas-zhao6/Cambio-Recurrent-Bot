"""One application worker is mandatory while rooms live in memory."""
import os

bind = '0.0.0.0:' + str(int(os.environ.get('PORT', '8080')))
workers = 1
worker_class = 'gthread'
threads = 64
worker_connections = 128
timeout = 120
graceful_timeout = 20
keepalive = 5
preload_app = False
max_requests = 0  # Recycling workers would erase all active tables.
forwarded_allow_ips = '*'  # Container port is reachable only behind Railway.
accesslog = None  # Avoid logging invite paths, socket IDs and chat request details.
errorlog = '-'
capture_output = True


def on_starting(server):
    # Fail closed if CLI/platform overrides introduce multiple game processes.
    if server.cfg.workers != 1 or server.cfg.worker_class_str != 'gthread':
        raise RuntimeError('Cambio requires exactly one gthread worker.')
    if server.cfg.preload_app or server.cfg.reload or server.cfg.max_requests:
        raise RuntimeError('Preload, reload and worker recycling are unsupported for in-memory rooms.')
