"""Production-only entrypoint. Configuration errors prevent serving traffic."""
from web.app import app, socketio, registry
from web.production import configure

configure(app, socketio, registry)
registry.start_sweeper()
