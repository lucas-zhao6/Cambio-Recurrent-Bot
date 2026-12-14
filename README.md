# Cambio Web

Cambio is a multiplayer hidden-card game for the browser. Play with friends or add a bot to the table. The server runs a custom Python rules engine and defaults to **OPD student**. In the full game you can also choose **Timing teacher**, Belief Rollout, Tree Search or one of three heuristic styles.

**[Play Cambio](https://cambio.lucas-zhao.com/)** · **[Read the recurrent-policy experiment](https://www.lucas-zhao.com/blog/cambio)**

## What’s in the repo

- `custom_game/`: rules, player observations, and search-based opponents.
- `web/`: Flask and Socket.IO server, rooms, and the browser client.
- `distillation/`: the recurrent policy architecture and distillation loss from the research experiment.
- `tests/`: rules, observation handling, and interface tests.

The research write-up compares a frozen recurrent student with a search teacher. The original v1.3 checkpoint remains offline. The live game and embedded round use a 636,673-parameter v1.5 model distilled from the timing teacher on 180,000 decisions sampled evenly across 2–6 player tables, including hands expanded by snap penalties. The weights are stored in `distillation/student-v15.npz`. The server checks its SHA-256 before accepting traffic and shares the NumPy weights across seats. Each bot gets fresh memory every round.

## Timing teacher

The full-game lobby offers the search policy that trained the default student. It samples hidden cards from its own seat’s observations, simulates possible plays, and estimates when to call Cambio. It uses separate random streams per seat and shares read-only model weights. Search takes more CPU time than the student. Both bots use the same bounded worker pool.

Docker compiles the rollout library in a separate stage. For a local Python launch or test suite, compile it once from the repository root with a C++17 compiler. Rebuild after editing either native source file.

```sh
c++ -std=c++17 -O3 -shared -fPIC custom_game/timing/roll.cpp -o custom_game/timing/roll.so
```

## Portfolio embed

The homepage offers a five-step practice hand at `/embed`, a single private
round at `/embed?play=1` and a link to the full game. Both entry points use
the same private seat. The embed releases its room after the last move and
keeps the results visible. Rematches belong to the full game.

The portfolio owns the three-button launcher. The practice hand, rules and private
room setup live in `web/static/embed`. After practice, the embed uses the same
decision and motion code as the room page in `web/static/js` (`house.js`,
`house-playback.js`, `card-preview.js` and `table-preview.js`). Keep gameplay
changes there so both surfaces stay in sync.

The rules dialog leaves the current hand in place, including the opening peek.
Use the current round’s `keep_cards_visible` value when describing peeks.
Run `python -m pytest tests/test_embed.py -q` in the game runtime before release.

## Running the server

The root `Dockerfile` builds the runtime. The production entry point expects an HTTPS origin (`CAMBIO_PUBLIC_ORIGIN`) and a locally generated `CAMBIO_SECRET_KEY` of at least 32 characters supplied through the environment. Set up TLS in front of the container. Keep a single application worker and replica: rooms live in memory and reset on restart.

## Credits

This project began with the [original Cambio course project by Hannah Hughes and collaborators](https://github.com/HannahHughes30/cambio.ai). It retains portions of that project's frontend and earlier code in Git history. The current game engine, search policies, and recurrent-policy experiment are later work. See the original repository for its contributors; this repo does not apply a blanket license to third-party code or assets.
