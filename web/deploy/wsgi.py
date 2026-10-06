"""Production-only entrypoint. Configuration errors prevent serving traffic."""
from web.app import app, socketio, registry
from web.production import configure
from web.embed import install_embed

configure(app, socketio, registry)
install_embed(app)
registry.start_sweeper()
