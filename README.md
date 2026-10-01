# Cambio multiplayer deployment

Private runtime snapshot for the Cambio Railway service. This repository contains
only the browser game, its required engine/policies, and the frozen CPU student.
It contains no training datasets, research workers, credentials or other models.

Build with the root `Dockerfile`. Use exactly one Railway replica and one Gunicorn
application worker; rooms and seat ownership live in memory and are lost on a
restart. Required service variables are `CAMBIO_PUBLIC_ORIGIN` (an HTTPS origin)
and a stable `CAMBIO_SECRET_KEY` supplied privately through Railway variables.
Health endpoint: `/healthz`. Railway supplies `PORT`.

Belief Rollout remains the default. Tree Search and Distilled student are
experimental choices. The original frozen student checkpoint is verified by
SHA-256 before serving traffic; no training runs inside this service.

`MANIFEST.json` identifies the reviewed runtime snapshot. The application derives
from https://github.com/HannahHughes30/cambio.ai and the local CambioBot work.
This private deployment snapshot does not grant a new license to upstream code.

Disable automatic deployments initially; coordinate maintenance after matches
finish. Do not add replicas or enable worker recycling. Apply resource controls
only to Cambio, never to the shared Railway workspace or YalieSearch.
