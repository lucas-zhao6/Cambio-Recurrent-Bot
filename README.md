# Cambio multiplayer deployment

Private runtime snapshot for the Cambio Railway service. This repository contains
only the browser game, its required engine/policies, and the frozen CPU student.
It contains no training datasets, research workers, credentials or other models.

Build with the root `Dockerfile`. Use exactly one Railway replica and one Gunicorn
application worker; rooms and seat ownership live in memory and are lost on a
restart. Required service variables are `CAMBIO_PUBLIC_ORIGIN` (an HTTPS origin)
and a stable `CAMBIO_SECRET_KEY` supplied privately through Railway variables.
Health endpoint: `/healthz`. Railway supplies `PORT`.

The approved responsive UI is enabled by the production entrypoint. OPD (the
original frozen student) is the default. The picker is ordered OPD, Belief Rollout,
Tree Search, then the three Base styles. The original frozen student checkpoint
is verified by SHA-256 before serving traffic; no training runs inside this service.

`MANIFEST.json` identifies the reviewed runtime snapshot. The application derives
from https://github.com/HannahHughes30/cambio.ai and the local CambioBot work.
This private deployment snapshot does not grant a new license to upstream code.

Coordinate deployments after matches finish; each restart clears active rooms.
Do not add replicas or enable worker recycling. Apply resource controls only to Cambio, never to the shared Railway workspace or YalieSearch.

Rooms expire after 30 minutes without meaningful human activity, even if tabs
remain connected. A host can use End table to close immediately for everyone.
Polling, automatic draws, bot moves, and reconnects do not extend the timeout.
Cleanup runs every minute and before room creation/access; the cap remains eight.

## Portfolio embed

`/embed` serves a guided two-player game against the original OPD Student. It
uses the same authenticated room/seat transport and frozen CPU policy as the
full game. `/embed-assets/*` serves its dedicated interface assets. Only the
embed document permits framing, restricted to `lucas-zhao.com`,
`www.lucas-zhao.com`, and this service itself. Other pages retain frame denial;
Socket.IO remains restricted to the game origin. No wildcard CORS, cookie,
engine, model, capacity, or deployment settings are changed.

The source of the embed interface is `assets/cambio/embed` in the portfolio
repository. Copy those files into `web/static/embed` when releasing updates.
Run `python -m pytest tests/test_embed.py -q` in the game runtime before release.
