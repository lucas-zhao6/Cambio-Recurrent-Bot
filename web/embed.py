"""Small, same-origin game client framed only by the portfolio website."""
from pathlib import Path
from flask import request, send_from_directory

FRAME_ANCESTORS = "'self' https://lucas-zhao.com https://www.lucas-zhao.com"


def install_embed(app):
    assets = Path(app.static_folder) / 'embed'

    @app.get('/embed')
    def embedded_table():
        return send_from_directory(assets, 'index.html')

    @app.get('/embed-assets/<path:filename>')
    def embedded_assets(filename):
        return send_from_directory(assets, filename)

    def embed_headers(response):
        if request.path == '/embed':
            response.headers.pop('X-Frame-Options', None)
            response.headers['Content-Security-Policy'] = f'frame-ancestors {FRAME_ANCESTORS}'
        return response

    # Flask runs response handlers in reverse order. Apply after the normal
    # headers so every other game page keeps its frame denial.
    app.after_request_funcs.setdefault(None, []).insert(0, embed_headers)
