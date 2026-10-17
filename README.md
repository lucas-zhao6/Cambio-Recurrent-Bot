# Cambio multiplayer deployment

Private runtime snapshot for the Cambio Railway service. This repository contains
only the browser game, its required engine/policies, and the frozen CPU student.
It contains no training datasets, research workers, credentials or other models.

Build with the root `Dockerfile`. Use exactly one Railway replica and one Gunicorn
application worker; rooms and seat ownership live in memory and are lost on a
restart. Required service variables are `CAMBIO_PUBLIC_ORIGIN` (an HTTPS origin)
and a stable `CAMBIO_SECRET_KEY` supplied privately through Railway variables.
Health endpoint: `/healthz`. Railway supplies `PORT`.

The approved responsive UI is enabled by the production entrypoint. Belief Rollout
is the explicit default, followed by Tree Search and the three Base styles. OPD
is temporarily offline for the variable-hand rules: it is absent from the picker
and rejected by server-side seat creation/dealing. Its frozen checkpoint remains
unchanged for offline work; normal serving does not load it. No training runs here.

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

`/embed` serves a guided two-player game explicitly labeled Belief Rollout. It
uses the same authenticated room/seat transport and native non-neural policy as
the full game. Existing OPD seats are never silently converted. `/embed-assets/*` serves its dedicated interface assets. Only the
embed document permits framing, restricted to `lucas-zhao.com`,
`www.lucas-zhao.com`, and this service itself. Other pages retain frame denial;
Socket.IO remains restricted to the game origin. No wildcard CORS, cookie,
engine, model, capacity, or deployment settings are changed.

The source of the embed interface is `assets/cambio/embed` in the portfolio
repository. Copy those files into `web/static/embed` when releasing updates.
Run `python -m pytest tests/test_embed.py -q` in the game runtime before release.

## Round setup and card visibility

The host-only **Keep cards visible** switch defaults to **off**. It sits beside
Room link in the pregame lobby, beside Rules and Connection policy during desktop
play, and in the mobile Table sheet. The switch selects the next game's setting.
A game locks its visibility when dealt: midgame changes never alter current cards,
peeks, logs, or reconnect snapshots. Lobby and postgame changes are silent. During
an active game, each actual change adds a server-owned table chat announcement,
for example “Host turned card visibility off for the next game.”
Guests cannot change the setting; pending values synchronize across host tabs,
reconnects and host transfers, and survive return to the same table's lobby.

Every game starts with an opening peek stage, with either visibility setting.
Each human sees only their own permitted bottom two cards and clicks **Ready**
in the actions area. There is no opening timer or automatic readiness. Bots are
ready immediately, but cannot play while any human is still peeking. Once every
human is ready, the starting seat draws automatically. Later draws retain their
existing behavior. Ready is seat-authorized, round-bound and idempotent; simultaneous
clicks cannot double-draw. In face-down mode, clicking Ready hides that player's
opening cards while they wait. With visibility on, known cards remain face up.

Reconnects preserve readiness: an unready player may finish their opening peek;
a ready player does not get it again. Disconnected humans still block the gate.
The existing 30-second grace policy lets the host explicitly choose temporary bot
cover, which releases that seat's obligation. A covered player returning before
the gate opens must ready their own seat; returning after play begins does not
replay old opening cards. Connected humans are never silently readied.

When visibility is off, ordinary hand snapshots omit card faces and activity uses
public descriptions. 7/8, 9/10 and black-K power peeks remain one-shot private
3.5-second reveals. Playback preserves these intervals even during rapid bot moves.
A checked swap hides both peeked faces before offering Swap or Keep. Public
discards, legitimate held draws and final results retain normal visibility.
The portfolio embed understands the same opening gate and private power playback.

The starting seat rotates on every successful deal, independently of scores or
ties. For Me, Michael, Dieter, the next orders are Michael, Dieter, Me and then
Dieter, Me, Michael. Rotation follows occupied seat identities, including bots;
reconnects and host transfers do not reset it. Departed seats are removed from the
cycle, new seats append after those waiting, and failed deals do not consume a
turn. Returning to the same lobby preserves the cycle; a new table starts fresh.
Each new game's policies receive the correct rotated seat indexes. Bot legal memory
tracks all public reveals independently of the card visibility setting.

Verification in a runtime with the optional CPU student installed:

```sh
python -m pytest tests -q
node --test tests/*.cjs
node --check web/static/js/house.js
node --check web/static/js/house-playback.js
node --check web/static/js/table-preview.js
```

Deploy only after active matches finish: the existing single-process,
in-memory room storage still loses games on a service restart. No deployment
or push is performed as part of preparing this feature.


## Private gameplay replays

Recording collects rounds containing human seats only. There is no recording
notice or opt-out UI, per the owner's request. No training, external upload or
public replay endpoint is included. Production uses the existing approved 5 GB volume mounted at `/data`, with a
1 GiB compressed-payload cap. Preserve that volume on every release. Local previews
keep recording disabled; no additional resource is needed for these rules.

The backend uses a private SQLite append spool with full synchronous transactions
and per-frame compression while a game is active. On completion it compacts the
entire game into two gzip JSONL streams, one for player records and one for hidden
truth, stored as separate archive rows. Repeated history and RNG state compress
across frames. No game content, timing or sequence numbers are dropped. SQLite
needs no additional database service.

Compaction verifies the decompressed byte hash and record count before committing.
Archive insertion, replacement of redundant spool rows, payload-byte accounting
and free-page reclamation happen in one SQLite transaction. FULL auto-vacuum
returns freed pages at commit, so old spool allocation does not remain on disk.
A failure before commit retains the complete spool; a successful commit retains
the complete archive. Startup/periodic maintenance retries completed spools after
an interrupted or failed compaction. Active/incomplete games remain append-durable
spools; restarting marks active episodes interrupted and does not restore rooms.
No actual human data has been collected or altered during development.

The private local exporter reads either representation from a consistent snapshot
and writes gzip JSONL copies. It never changes or deletes retained source games.
Existing un-compacted v1 stores migrate losslessly on startup to FULL auto-vacuum;
that one-time SQLite VACUUM can temporarily need an additional database-sized file.
Keep disk headroom for migration and rollback journals.

Provision an authorized persistent volume first, with a dedicated directory
outside the application tree, mode 0700, writable by container UID 10001. Verify
that the path is on the volume and survives redeployment, then set these service
variables (none is a credential):

```text
CAMBIO_REPLAY_ENABLED=1
CAMBIO_REPLAY_DURABLE=1
CAMBIO_REPLAY_DIR=/data/cambio-replays
CAMBIO_REPLAY_MAX_MIB=128
```

The durable flag is an operator acknowledgement, not automatic proof of a mount.
Missing/unwritable/unverified storage disables recording with a clear server log;
gameplay continues. At runtime storage failure stops that room's collection,
preserves committed partial data, and logs an error without private payloads.
The default is off; no local preview collects actual human games.

Limits are deliberately conservative: a default **128 MiB** of compressed payload
(whole-game archives plus active spools), configurable with
`CAMBIO_REPLAY_MAX_MIB` from 32 to 4096 after approving sufficient volume capacity.
A new game requires 8 MiB of free payload headroom. Each active episode is capped
at 8 MiB, and there is a 5,000-episode limit. The main SQLite file ceiling is the
payload cap plus the larger of 64 MiB or half the cap: 192 MiB at the default,
768 MiB at a 512 MiB cap. Allow up to another main-file-sized rollback journal
(and database-sized temporary space for an existing-store migration). There is
no WAL: the store deliberately uses SQLite DELETE journaling.

At capacity collection pauses with a server warning showing bytes, cap and episode
count; an oversized episode remains explicitly incomplete. After 30 days, new
collection pauses for an operator retention review. **No retained games are
automatically deleted.** Lossless compaction changes their representation only.
Operator export/retention/capacity decisions are required before resuming a paused
store. Warnings contain no private card data, and gameplay keeps working.
Room expiry and End table never erase stored replays.

Each episode has a fresh random ID and numbered seats, without a cross-game
player identity. Stored fields include permitted engine observations, every
accepted action (including passes and automatic draws), structured invalid-action
categories, server timing, actual viewer-filtered deliveries and private peeks,
untrusted client presentation acknowledgements, opening-ready events, connection/recovery changes,
settings, outcome and interrupted boundaries. Engine/rules/deck/action schema,
source hashes, bot types, temporary cover, quick-bot mode and the frozen model
hash are recorded. Player names, room/seat/browser tokens, chat, IPs, cookies,
raw invalid payloads and user-agent strings are excluded. Rejected unbound or
rate-limited transport traffic is not a gameplay sample.

The `ground_truth` table stores the shuffled world and RNG state separately from
policy/player records. Both tables are server-private. Never feed hidden truth
or another player's observation to a policy. In face-down mode engine knowledge
still remembers previous peeks; human visual-input datasets must use that seat's
`delivery` records plus the visibility setting and peek timing, not assume the
engine memory was displayed. Histories are regenerated with numbered pseudonyms
by an identical shadow engine, leaving the live engine and bot memory untouched.

Timing is server-monotonic per episode. Delivery is not proof of display;
presentation acknowledgements are untrusted client reports and include whether
inputs were enabled and peeks visible. Preserve all opportunities, including
passes, disconnects, animation delays, automatic draws and bot-covered actions;
do not treat elapsed time since an engine transition as human deliberation time.
Incomplete, interrupted, storage-error and size-limited episodes are excluded
from the completed-game exporter. No training dataset or training job is created.

Offline/local export (use a fresh private output directory outside the app):

```sh
python -m web.replays --directory /data/cambio-replays --export /private-backup/cambio-export
# Only when hidden-state analysis is explicitly needed:
python -m web.replays --directory /data/cambio-replays --export /private-backup/cambio-with-truth --include-ground-truth
```

The exporter takes a consistent read-only snapshot, writes mode-0600 gzip JSONL
files, and retains the source. Hidden state uses separate `.ground_truth` files;
it is omitted by default. Keep exports access-restricted and out of public/static
folders and Git. A volume is persistence, not a backup: arrange an approved local
or volume snapshot backup and test restore before relying on it. No external
backup destination or paid storage has been configured by this change.

Deployment remains a single process/replica. Restart/redeploy drops active rooms,
seats and chat; coordinate it between games. Durable recorded data survives,
with unfinished matches labelled interrupted. Do not scale replicas against this
SQLite spool without redesigning ownership and live-room state.


### Approved Railway storage deployment

The initial persistent volume is 5,000 MB mounted at `/data`, with
`CAMBIO_REPLAY_MAX_MIB=1024` (1 GiB payload). The SQLite main-file ceiling is
1,536 MiB; reserve another 1,536 MiB for a rollback journal and migration headroom.
At the documented $0.15/GB-month volume rate, even 5 GB used costs about $0.75/month,
within the approved $1/month additional-storage budget. Compute remains separate.

Use `python -m web.deploy.start` as the start command. Railway mounts volumes as
root, so `RAILWAY_RUN_UID=0` permits only the bootstrap to initialize the actual
mounted `/data/cambio-replays` directory as UID/GID10001 with mode0700. The bootstrap
clears supplementary groups and drops to UID/GID10001 before starting Gunicorn.
It refuses symlinks or an unmounted fallback; setup failure disables recording
while the game still runs as the unprivileged app user. Set the existing replay
variables only after provisioning the approved volume. Verify a marked synthetic
episode survives a controlled restart before treating storage as verified.

`CAMBIO_REPLAY_VERIFY=1` enables the temporary deployment persistence check: it
creates one full synthetic replay with status `synthetic` (excluded from completed
human exports), stores a private checksum marker, then verifies that same replay
on subsequent startup. Disable the flag after successful restart verification.
No private card payloads are logged; only synthetic episode ID/checksum/count.


## Public snap attempts and growing hands

Every nonempty seat gets one optional snap opportunity after a discard and any
associated drawn-card power. Any subset of own cards may be attempted, checked
against the original discard rank. Each attempt reveals publicly; matches leave
the hand, misses return and each adds one unseen penalty card. Public knowledge
persists; penalty faces remain private. If no drawable cards remain even after
recycling, the round ends and current hands are scored. There is no hand-size cap.

Non-neural heuristics/search policies retain conservative known-match candidates;
unknown guesses are not forced on them. All policies use complete variable-length
observations. Sampled worlds preserve card conservation and authorized knowledge.
Five/six cards use three columns; above six, visible continuation and scrolling
keep every slot reachable. Penalties reserve final slots before sequential flight.
Replay rules/schema identify these public attempts as house-v1.5-public-snap-attempts
and custom-game-action-v3-public-snap-attempts.


## Native non-neural policies and search review

Policies consume only the immutable current `Observation`. `DecisionModel`
values every current slot from its token and the finite unseen-card multiset,
including exclusion of a known held card. Public failed snaps therefore affect
all players' estimates; private penalty faces do not. Hand totals, replacement,
peek selection, cross-player/third-party swaps and checked king swaps support
all actual hand sizes. The five visible non-neural bots are the three Base
styles, Belief Rollout and Tree Search. The separate historical backend-only
`base`, `smart`, `bayesian`, `bayesian_v2`, the `rollout` alias and the non-menu
`disruptive` seat type are explicitly retired: new seats and stale-seat dealing
return a clear error, without substitution. This is an API compatibility change, not a rename or a claim to
preserve those old architectures. No old Player object, four-card tracker or
action translator is used by supported policies. Unused `agents/`, the old `game.py` engine and `custom_game/legacy.py` adapter
are removed from this deployment snapshot and Docker inputs. Research copies
and the temporarily disabled OPD source/checkpoint remain unchanged.
`disruptive` remains an internal rollout style, not a selectable table bot. Playing strength has not been established by
rule-conformance tests.

The engine accepts any canonical own-slot snap subset. The shipped bot candidate
set deliberately includes only remembered matches; the native score policy keeps
negative-value kings. `snap_guess_gain` assesses immediate expected score change
from an unknown attempt, including a miss penalty and available recycling. This
assessment is not a complete game-value model: revealing a miss and an exhausted
round also matter. Controlled guessing has not been strength-validated. Policy
candidates must never be described as the entire legal snap action domain.

Search uses the same engine transitions, observation-only continuations and
finite-deck sampled worlds. A terminal tie contributes `1 / number_of_winners`.
No truncated rollout receives a fabricated terminal result.

Both searches use progressive widening over the complete policy candidate list.
Native observation scores guide admission order; every third admitted action is
sampled uniformly from the remaining list. The active set grows with the square
root of completed visits, so promising actions are revisited while every candidate
remains reachable. Neither search uses heuristic scores as win probabilities or
pseudotrials. Flat search samples a fresh hidden world for each trial; Tree Search
samples a fresh world for each simulation and applies the same widening rule at
its information-set nodes. Continuation policies receive only their observations.

Final selection uses the most-supported completed action, with observed fractional
win credit breaking visit ties. It does not require all root candidates to have
been tried. An unvisited action cannot beat a visited one using a heuristic prior.
Only a search with zero completed trajectories uses its native first choice, and
reports `no_completed_simulation`. No unfinished trajectory is backed up.

The default limits are 6,000 engine transitions, 1,000 transitions per trajectory,
and one second per decision. Deadline checks occur before each transition and
simulation; a single in-progress operation or operating-system scheduling can
slightly overshoot. Diagnostics report completed visits, candidate coverage,
truncation and stopping reason. Incomplete root coverage is expected on large
hands and does not by itself discard the evidence obtained. This is a native
bounded search design, not a claim of exhaustive exploration or solved play.

Release requires rule/privacy regressions, paired strength and held-out decision
comparisons, enlarged-hand adversarial checks, latency checks under the production
CPU limit, and independent review. OPD remains temporarily unavailable.


The reproducible local harness is `tools/evaluate_search.py`. Run its `games`,
`decisions`, or `large` mode with `--output /tmp/cambio-search-evaluation`.
It uses only the current engine, immutable observations and local simulations;
it does not connect to production. `decisions` compares against the former
exhaustive 36-world allocation, with corrected fractional tie credit, then scores
selected moves on 128 separate common held-out worlds. It does not reuse the
search worlds to assess the chosen action.

The October 2026 review batch comprised 144 full games (48 paired starting
situations), 36 ordinary decision positions and nine enlarged-hand positions.
Mean win credit in the full games was 0.3125 for Base, 0.40625 for Belief Rollout
and 0.45833 for Tree Search. Held-out ordinary decision credit was 0.3912, 0.4082
and 0.4062 respectively, versus 0.4065 for exhaustive search. These finite,
seeded tests support this implementation; they do not establish optimality,
equivalence on all states, or strength against every human/opponent style.
The belief model still samples uniformly among compatible hidden deals.

A separate Linux check at a 0.5-CPU quota tested 48 ordinary/large search decisions:
maximum measured latency 1.002 seconds, at least eight completed trials supporting
each selected move, and zero no-evidence fallbacks. Measurements are not a
worst-case service latency guarantee under arbitrary system contention.
