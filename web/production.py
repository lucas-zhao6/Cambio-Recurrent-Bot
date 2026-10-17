"""Explicit production setup; the loopback development launcher is unaffected."""
import os
import threading
from urllib.parse import urlsplit

from werkzeug.middleware.proxy_fix import ProxyFix

PUBLIC_BOT_TYPES = ('rollout_baseline', 'tree', 'balanced', 'aggressive', 'cautious')


def settings(environ=None):
    env = os.environ if environ is None else environ
    secret = env.get('CAMBIO_SECRET_KEY', '')
    origin = env.get('CAMBIO_PUBLIC_ORIGIN', '')
    parsed = urlsplit(origin)
    if len(secret) < 32:
        raise ValueError('Production requires CAMBIO_SECRET_KEY with at least 32 characters.')
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or
            parsed.password or parsed.path or parsed.query or parsed.fragment or
            parsed.port == 0):
        raise ValueError('CAMBIO_PUBLIC_ORIGIN must be one HTTPS origin without a path.')
    limits = {}
    for name, default, low, high in [('MAX_ROOMS', 8, 1, 32),
                                    ('MAX_CONNECTIONS', 32, 6, 48),
                                    ('BOT_SLOTS', 1, 1, 2)]:
        value = int(env.get('CAMBIO_' + name, default))
        if not low <= value <= high:
            raise ValueError('CAMBIO_' + name + ' is outside the supported production range.')
        limits[name] = value
    return dict(secret=secret, origin=origin, host=parsed.hostname, **limits)


def configure(app, socketio, registry, *, environ=None, warm_student=False):
    config = settings(environ)
    app.config.update(SECRET_KEY=config['secret'], SESSION_COOKIE_SECURE=True,
                      SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE='Lax',
                      SESSION_COOKIE_NAME='__Host-cambio', SESSION_COOKIE_PATH='/',
                      SESSION_COOKIE_DOMAIN=None, TRUSTED_HOSTS=[config['host'], 'healthcheck.railway.app'],
                      CAMBIO_MAX_CONNECTIONS=config['MAX_CONNECTIONS'],
                      CAMBIO_ALLOWED_BOT_TYPES=PUBLIC_BOT_TYPES,
                      CAMBIO_REVIEWED_UI=True)
    # Railway terminates TLS. Trust one protocol hop, never forwarded host/IP.
    # Direct container access must stay private to Railway's edge.
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=0, x_proto=1, x_host=0, x_port=0, x_prefix=0)
    # Exact browser origin also protects Socket.IO's route outside Flask routing.
    socketio.server.eio.cors_allowed_origins = [config['origin']]
    registry.max_rooms = config['MAX_ROOMS']
    from web import house_manager
    house_manager.BOT_SLOTS = threading.BoundedSemaphore(config['BOT_SLOTS'])

    @app.after_request
    def production_headers(response):
        response.headers['Strict-Transport-Security'] = 'max-age=31536000'
        return response

    # OPD is offline for these rules. Normal startup must not load its checkpoint.
    # Keep explicit opt-in warmup for offline compatibility checks only.
    if warm_student:
        from web.student_policy import load_model
        model = load_model()
        if next(model.parameters()).device.type != 'cpu':
            raise ValueError('Production student must run on CPU.')
    return config
