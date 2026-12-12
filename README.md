# Cambio Web

Cambio is a multiplayer hidden-card game for the browser. Play with friends or add a bot to the table. The server runs a custom Python rules engine and offers heuristic, rollout, and tree-search opponents.

**[Play Cambio](https://cambio.lucas-zhao.com/)** · **[Read the recurrent-policy experiment](https://www.lucas-zhao.com/blog/cambio)**

## What’s in the repo

- `custom_game/`: rules, player observations, and search-based opponents.
- `web/`: Flask and Socket.IO server, rooms, and the browser client.
- `distillation/`: the recurrent policy architecture and distillation loss from the research experiment.
- `tests/`: rules, observation handling, and interface tests.

The research write-up compares a frozen recurrent student with a search teacher. The live game currently offers search and heuristic bots; the research checkpoint in this repo is not a selectable live opponent.

## Running the server

The root `Dockerfile` builds the runtime. The production entry point expects an HTTPS origin (`CAMBIO_PUBLIC_ORIGIN`) and a locally generated `CAMBIO_SECRET_KEY` of at least 32 characters supplied through the environment. Set up TLS in front of the container. Keep a single application worker and replica: rooms live in memory and reset on restart.

## Credits

This project began with the [original Cambio course project by Hannah Hughes and collaborators](https://github.com/HannahHughes30/cambio.ai). It retains portions of that project's frontend and earlier code in Git history. The current game engine, search policies, and recurrent-policy experiment are later work. See the original repository for its contributors; this repo does not apply a blanket license to third-party code or assets.
