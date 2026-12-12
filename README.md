# NFL Head Coach 2026 (NFL-GM)

An analytics driven NFL franchise simulation. You act as head coach and general manager: build the roster, manage the cap, draft, trade, game plan, call the game, and face the press afterward.

The interface follows a war room style: dense, data rich, closer to a trading terminal than a consumer game.

> Status: prototype. Live rosters, ratings and cap hits are wired in (PR #12, merged 18 November 2026). Game state still lives in memory and resets on page reload. See [Project status](#project-status) and [Known limitations](#known-limitations).

## Features

| Area | What it does | Main files |
|---|---|---|
| Team selection | Pick one of 32 franchises | `components/TeamSelection.tsx` |
| Dashboard | Franchise overview, standings, schedule | `components/Dashboard.tsx` |
| Roster and depth chart | Roster table, depth chart visualizer, live roster sync with a change preview | `components/RosterView.tsx`, `components/DepthChartVisualizer.tsx`, `components/FirecrawlRosterModal.tsx` |
| Salary cap | Cap hits, dead cap, restructures, releases | `services/financeService.ts`, `utils/capUtils.ts`, `components/CapModals.tsx` |
| Free agency and contracts | Market, negotiation, player demands | `components/FreeAgency.tsx`, `components/ContractNegotiation.tsx` |
| Trades | Trade builder and history | `components/TradeCenter.tsx` |
| Draft and scouting | Draft room, scout assignments, prospect grades | `components/DraftRoom.tsx`, `components/ScoutingView.tsx` |
| Game plan and match sim | Weekly plan, play calling, game simulation | `components/GamePlan.tsx`, `components/MatchSim.tsx` |
| Player progression | Weekly development, skill points, aging, retirement | `services/progressionService.ts` |
| Coach office | Weekly agenda, coach skills, philosophy, press conferences | `components/CoachOffice.tsx`, `data/hc09Data.ts` |
| Staff and Hall of Fame | Coaching staff, career milestones, awards | `components/StaffView.tsx`, `components/HallOfFame.tsx` |
| AI advisory | Draft strategy, tactical advice, highlight scripts (Gemini) | `server.ts`, `services/geminiService.ts` |

## Tech stack

- React 19 and TypeScript 5.8
- Vite 6 for the client build
- Express 5 server (`server.ts`) that serves the app and hosts the `/api` routes
- Google Gemini through `@google/genai` for AI features
- Firecrawl for live data (optional): the NFL.com provider for rosters, page fetches for Spotrac cap tables
- nflverse public CSV releases for teams, season stats and depth charts
- Node's built in test runner through `tsx --test`
- recharts, lucide-react, motion

## Getting started

Requires Node.js 22 or newer.

```bash
git clone https://github.com/jakerasch712/NFL-GM.git
cd NFL-GM
npm install
cp .env.example .env.local   # then fill in the keys below
npx tsx --env-file=.env.local server.ts
```

The app runs at http://localhost:3000. Express and Vite share that one port in development.

> Server keys must be loaded with `--env-file` (or exported in your shell). The server does not read `.env.local` on its own yet, so plain `npm run dev` starts with no Gemini or Firecrawl key. The same applies to the scripts below. A code fix is planned; see [Known limitations](#known-limitations).

Without any keys, `npm run dev` still runs the game on curated and generated rosters.

### Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | For AI features | Draft strategy, tactical advice, highlight scripts, roster extraction |
| `FIRECRAWL_API_KEY` | Optional | Live rosters from NFL.com. Without it the server uses its cache, then `data/snapshots/rosters.json` |
| `ROSTER_SEASON` | Optional | Season to request. Empty uses the provider's current season |
| `ROSTER_CACHE_TTL_HOURS` | Optional | Hours before a team roster is refetched. Default 168 |
| `ROSTER_ADMIN_TOKEN` | Optional | Enables `POST /api/rosters/refresh` when set |
| `ROSTER_CONTRACT_SOURCE` | Optional | `spotrac` (default) or `none` for fully modelled contracts |

The app loads and plays without any key. AI panels return errors until `GEMINI_API_KEY` is set. Live roster sync needs `FIRECRAWL_API_KEY` or a snapshot file.

Never commit real keys. `*.local` files are ignored by git.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Starts Express with Vite middleware on port 3000 (no env file loaded) |
| `npm run build` | Builds the client to `dist/` and bundles the server to `dist/server.cjs` |
| `npm start` | Runs the production server from `dist/`. With keys: `node --env-file=.env.local dist/server.cjs` |
| `npm run lint` | Type checks with `tsc --noEmit` |
| `npm test` | Runs the roster pipeline, nflverse and sim calibration tests (86 tests) |
| `npm run rosters:snapshot` | Fetches all 32 rosters and cap pages and writes `data/snapshots/rosters.json`. Needs the key: `npx tsx --env-file=.env.local scripts/buildRosterSnapshot.ts` |
| `npm run ratings:inputs` | Rebuilds `data/snapshots/ratings-inputs.json` from nflverse (free, no key) |
| `npm run sim:backtest` | Simulates 2000 games between two league average teams and compares totals with real NFL numbers. Exits 1 when a gated metric is out of tolerance (`SIM_GAMES`, `SIM_SEED` env vars) |
| `npm run calibration:build` | Rebuilds `data/snapshots/sim-calibration.json` from nflverse play by play. Needs Python 3.10+ and `pip install -r scripts/etl/requirements.txt` (see [Sim calibration](#sim-calibration)) |

## Project structure

```
App.tsx                 App shell, global state, view routing
index.tsx, index.html   Client entry
server.ts               Express server and AI routes
server/                 Live roster pipeline: provider client, normalizer, ratings, contracts, cache, routes
engine/                 Pure game logic shared by client and server (roster merge, roster types, sim calibration lookups)
tests/                  Roster pipeline tests with trimmed real NFL.com and Spotrac fixtures
scripts/                Roster snapshot and ratings inputs builders
scripts/etl/            Python ETL (nflreadpy): play by play calibration
data/snapshots/         Committed offline data: ratings inputs (and the roster snapshot once generated)
types.ts                Shared domain types (Player, Contract, LeagueState, ...)
constants.ts            Teams, coaches, draft class, picks, plays
engine/season/         Season loop: schedule generator, standings, playoffs, week simulation
store/                 Single reducer store: the whole franchise, one action per change (franchiseStore.ts)
engine/offseason/      Offseason: aging, retirement, contract expiry, re-signing, free agency, draft, cap
components/             One file per screen or modal
services/               Progression, finance, history, AI, nflverse clients
utils/                  Cap math helpers
data/                   Curated rosters, coach office data and snapshots
documentation/          Game design notes and roadmap
```

## API routes

AI routes live in `server.ts`. Roster routes live in `server/routes/rosters.ts`.

| Route | Method | Purpose |
|---|---|---|
| `/api/health` | GET | Liveness check |
| `/api/nflverse/teams` | GET | nflverse team names, colours and logos (cached on disk) |
| `/api/nflverse/rosters` | GET | Active players for `?season=` (default: `NFLVERSE_SEASON`, else the newest season with a roster file) |
| `/api/nflverse/schedules` | GET | Real games of one `?season=` |
| `/api/nflverse/calibration` | GET | The committed sim calibration snapshot |
| `/api/nflverse/status` | GET | Configured season, cache ttl, whether a calibration file exists |
| `/api/rosters/status` | GET | Whether a live key and a snapshot are available |
| `/api/rosters/league` | GET | All stored rosters (cache and snapshot). Never calls the provider |
| `/api/rosters/:team` | GET | One team roster with ratings and contracts: fresh cache → live fetch → stale cache → snapshot |
| `/api/rosters/refresh` | POST | Refetch all 32 teams. Requires the `x-admin-token` header |
| `/api/rosters/spotrac-sync` | POST | Gemini search grounded roster and contract lookup |
| `/api/rosters/live-search` | POST | Gemini search grounded roster lookup |
| `/api/draft/strategy` | POST | Draft board analysis |
| `/api/coach/tactical-advice` | POST | Weekly opponent advisory |
| `/api/highlights/generate` | POST | Post game highlight script |
| `/api/ai/model-info` | GET | Model metadata for the UI |

## Roster data

Live rosters pass through a deterministic pipeline in `server/rosters/`. No LLM is involved.

| Data | Source | Real or modelled |
|---|---|---|
| Names, positions, status, jersey, age, size, college | NFL.com through Firecrawl | Real |
| Depth chart order | nflverse depth charts | Real |
| Ratings | nflverse season stats (current and previous season) plus depth rank, blended with a position, experience and age baseline | Modelled from real production |
| Cap hit, league salary cap | Spotrac team cap pages through Firecrawl | Real |
| Contract length, years left, bonus, guarantees | Game model, solved so the cap formula returns the real cap hit | Modelled |

How it fits together:

1. `normalize.ts` maps provider records to game positions and statuses. Unmapped codes are skipped and reported, never guessed.
2. `performance.ts` turns nflverse stats into a production percentile per position and reads the newest depth chart. `npm run ratings:inputs` writes the result to `data/snapshots/ratings-inputs.json` (committed, refresh weekly in season).
3. `ratings.ts` blends baseline and production and applies the depth adjustment. Same inputs always give the same roster.
4. `spotrac.ts` parses cap tables with a fixed pattern and matches players by name within the team. Unmatched players get a modelled contract.
5. Hand curated players in `data/nflRosters.ts` still override ratings by name.
6. `engine/rosterMerge.ts` merges a roster into a save by player ID, keeping progression, contracts and morale.

Every weight, threshold and mapping lives in `server/rosters/config.ts`.

Known weak spots in the ratings: offensive linemen have no box score stats and are rated from depth rank and experience only; defensive ratings come from tackles, sacks and takeaways, which undervalue coverage players; kickers and punters share one position.

At startup the app seeds teams from whatever the server has stored (cache or snapshot) and falls back to the curated list plus the nflverse 2024 file for the rest. Use the roster screen's sync button to fetch one team live and preview the changes before applying.

Spotrac's terms of use restrict automated collection. The server fetches at most one cap page per team per cache period, but review their terms before any public or commercial deployment. Set `ROSTER_CONTRACT_SOURCE=none` to turn the fetch off.

## Data refresh

| Data | Command | Cost | When |
|---|---|---|---|
| Ratings inputs (nflverse stats and depth charts) | `npm run ratings:inputs` | Free | Weekly in season |
| League roster and cap snapshot | `npx tsx --env-file=.env.local scripts/buildRosterSnapshot.ts` | About 192 Firecrawl credits (32 roster calls at 5 credits, 32 cap pages at about 1 credit) | Start of season, after the trade deadline, or whenever the offline fallback should be current |
| One team, live | Sync button on the roster screen | 6 credits on a cache miss, free on a cache hit | Any time |

Commit the updated files in `data/snapshots/` so the game starts offline with current data.

## Sim calibration

`scripts/etl/pbp_calibration.py` turns three finished seasons of nflverse play by play (through `nflreadpy`) into `data/snapshots/sim-calibration.json`: pass rate by down and distance, completion and interception rates by air yards, yards per carry distributions, 4th down decisions and conversions, field goal make rate by distance, penalties, turnovers, scoring and home field edge. The game never reads play by play at runtime.

```bash
pip install -r scripts/etl/requirements.txt
npm run calibration:build                       # last 3 finished seasons
python3 scripts/etl/pbp_calibration.py --seasons 2022 2023 2024 2025
```

- Rates in cells with fewer than 150 plays are `null`; `engine/simCalibration.ts` falls back to a coarser table.
- `engine/simCalibration.ts` validates the file (`parseSimCalibration`) and exposes lookups such as `neutralPassRate`, `fieldGoalMakeRate` and `fourthDownGoRate`. Tests fail if a rebuild produces values outside the plausible NFL range.
- Checked against official totals: completion rate 64.6% (official 64.7%), sack rate 6.96% (official 6.97%) for 2023 to 2025.
- Rebuild once per season, after the regular season ends. Output changes the sim, so review the diff before committing.

## Save system

Franchises persist in the browser (IndexedDB, works offline). Code is in `engine/save/` (pure model, migrations, codec, stores), `hooks/useFranchiseSave.ts` and `components/SaveManager.tsx`.

- Autosave two seconds after the last change and when the tab is hidden or closed. The previous autosave is kept, so a failed write never costs the franchise. Starting a new franchise first archives the current autosave as a named slot.
- Header badge shows the sync state (unsaved, saving, saved with time, failed). Click it for the save manager: named slots, load, overwrite, delete (with confirm), export and import as `.nflgm.json`.
- Every save carries a schema version. Add a function to `MIGRATIONS` in `engine/save/migrations.ts` whenever `FranchiseState` changes shape. Saves from a newer build are refused, never overwritten. Export files carry a checksum and are validated on import.
- Not saved: a match in progress (saves happen between games) and UI only state such as open modals.

## Season loop

`engine/season/` turns the match engine into a league. Pure TypeScript, saved with the franchise (schema version 2).

- **Schedule** (`schedule.ts`): the NFL formula. 17 games and one bye (weeks 5 to 14) per team: 6 division, 4 in a rotating division of the own conference, 4 in a rotating division of the other conference, 2 same place games, 1 more same place game against the other conference. Week 18 is all division games. Only the week of each game is searched (seeded min conflicts), so a year always gives the same schedule. Last season's division finish picks the same place opponents.
- **Advance Week** (`franchise.ts`, `season.ts`): simulates every unplayed game up to the current week with the seeded engine (so a skipped week or an old save is caught up), writes the records, and builds the playoff field after week 18. A game you coach in Gameday is stored as played and never re-simulated.
- **Standings** (`standings.ts`): record, points, streak, division rank and seeds 1 to 7 per conference. Tiebreakers: head to head (two teams), division record, conference record, point differential, then a seeded draw. Not modelled: strength of victory, strength of schedule, common games.
- **Playoffs**: wild card (week 19), divisional, conference final, Super Bowl (week 22, neutral site, no home bonus). Seed 1 has a bye, the bracket reseeds each round, a tied playoff game is replayed with a new seed.
- **After the Super Bowl** the button becomes Start next season: new year, new schedule, records reset. History keeps one line per season. The rollover now goes through the offseason first (see below).
- Team `record` text is derived from the season; nothing edits it by hand.

## Offseason

`engine/offseason/` runs between two seasons. Pure, seeded TypeScript (no `Math.random`), saved with the franchise (schema version 3). Every assumption lives in `tuning.ts`; every money formula is commented in `market.ts` and `cap.ts`.

| Stage | What happens |
|---|---|
| Begin (after the Super Bowl) | Cap grows 6%. Everyone ages one year and progresses (age curve, development trait, noise). Retirement by age and rating (Hall of Fame eligible flagged). Contracts tick down. CPU teams decide on their expiring players. Draft order from the final standings and playoff exit (18 non playoff teams first), picks for three years (traded picks keep their owner), and a 305 player class generated from the league's own rating distribution. |
| Re-sign | Your expiring players at their asking price and chosen length. Players you leave go to the market. |
| Free agency | You sign and release (dead cap = unamortised bonus). Five CPU waves: biggest need first, best affordable player, a reserve kept for rookies. Asking prices fall 8% a wave. |
| Draft | Seven rounds, 224 picks. You pick when on the clock, or sim to your pick or the whole draft. Rookies get a scale contract. Undrafted players go to the market. |
| Finish | Every team is brought to the positional minimum, CPU teams cut to 53 and under the cap. You cannot start the season over the cap or over 53 players. |

Cap rule: a team's cap used is the top 51 cap hits plus dead cap. Tested: 8 offseasons in a row for a thin (14 per team) and a full (53 per team) league keep rosters between 34 and 53, every CPU team under the cap, the free agent pool bounded, unique ids and a league mean that settles instead of running away.

Known limits (technical debt): the weekly in season player progression (`services/progressionService.ts`) still uses `Math.random`, so it runs outside the reducer; in season releases create no tracked dead cap; the offline roster file has only about 14 players per team and almost all contracts expire in the first offseason (the full snapshot has about 53 per team); CPU teams pay no dead cap; no compensatory picks, franchise tags, fifth year options, restricted rights or coach and scout contracts; draft order ties ignore strength of schedule; scouting does not yet change what you see of a prospect.
- Known gaps: in a coached away game the engine still treats the player as the home side, so away games get no home bonus for either team; no injuries in the CPU simulations; neutral weather in simulated games.

## Match sim engine

`engine/sim/` is a seeded, pure play by play game engine. Same seed, same teams, same game. It never calls `Math.random` and has no UI code.

```
engine/sim/
  rng.ts          SFC32 generator seeded from a string, labelled forks, log odds helpers
  tuning.ts       Every assumed number in one place (rating to probability effects, CPU rules, home field)
  units.ts        Nine unit ratings per team (QB, RB, receivers, blocking, rush, run defense, coverage, kicker) and matchup edges
  plays.ts        Run, pass, kick, punt, penalty and conversion resolution from the calibration tables
  playCalling.ts  CPU play calling and 4th down decisions from real rates by game state
  game.ts         createGame, stepGame, simulateGame: clock, downs, scoring, overtime
  backtest.ts     Simulated totals against the NFL totals in the calibration file
```

- Probabilities come from `data/snapshots/sim-calibration.json` (yards are drawn from real quantile tables by down, distance and depth). Team ratings only shift those probabilities on the log odds scale, so two league average teams reproduce the NFL.
- `npm run sim:backtest` is the balance check. Latest run (2000 games): all gated metrics inside tolerance. Plays, pass rate, completion, sack, yards per carry and completion, turnovers, field goal and turnover shares, drives per game, points per team game (21.0 against 22.6), 1st to 4th down yards and conversion, overtime and home margin pass.
- Known gaps, all visible in the backtest: punt share of drives is 2.6 points high (the sim leaves 4th and long more often: no checkdown or draw model on 3rd and long); home win rate is high for the fitted home margin and points per team game run about 7 percent low at larger samples (identical teams score with less spread, sd 8.5 against 9.9, and TD drive share is 2 points low); `Drive share: punt` and `Home win rate` are marked as known gaps and do not fail the run.
- Not built yet: timeouts, kickoff return and special teams fumbles, player level stats, injuries, weather. 

`components/MatchSim.tsx` (Gameday Sideline) now plays on this engine. `engine/sim/session.ts` holds the pure glue: play book to engine call, weather to conditions, composure and coach perks as rating points, box score and win probability. The screen keeps the engine state in a ref, steps it once per snap (the user's call on offense, the engine's CPU on defense) and shows what the engine returns. The seed is `team/opponent/week`, so the same calls replay the same game. The calibration JSON is bundled, so a match works offline.

## Project status

| Phase | Scope | Status |
|---|---|---|
| 0 | Remove exposed keys, lock down the AI routes, add CI | Not started |
| 1 | Live rosters, nflverse ratings, real cap hits, roster merge | Built and merged. League snapshot not generated yet |
| 2 | Save system | MVP built (reducer store still open) |
| 3 | Move simulation and cap rules into a seeded engine | Not started |
| 4 | CPU teams, full calendar, mobile layout | Not started |

Details and the full findings list are in the [roadmap](documentation/ROADMAP.md).

## Known limitations

- No save system. All franchise state is React state and is lost on reload.
- nflverse rosters follow the newest season that has a file (2026 today), while the game year is 2027. Set `NFLVERSE_SEASON` to pin one. Players outside the live roster pipeline still get a placeholder overall (stable per player, not production based).
- The match screen runs on the seeded sim engine. Timeouts and the red flag challenge are still screen side rules, and weather, composure and coach perk effect sizes are assumed values in `engine/sim/session.ts`.
- Simulation and game rules live inside UI components. Tests cover the roster pipeline only; there is no CI yet.
- The AI `/api` routes have no authentication or rate limiting, and the Gemini key is still injected into the client build. Do not deploy publicly as is.
- Two lockfiles are committed (`package-lock.json` and `bun.lock`).
- No league snapshot is committed yet, so a fresh install without a Firecrawl key has no live rosters.
- The server and scripts do not load `.env.local` (use `--env-file` as shown above).
- The roster cache is keyed by team, not season. After changing `ROSTER_SEASON`, delete `.cache/rosters` or the old season is served until the cache expires.
- A failed team during `rosters:snapshot` overwrites the existing snapshot without that team. Check the command output before committing the file.
- NFL.com team codes and Spotrac page addresses are verified for Atlanta only; the first full snapshot run will confirm the rest.
- The depth chart screen still has the older Gemini based Spotrac sync.

## Documentation

- [Game design document V2](documentation/GDD_REFINEMENT_V2.md)
- [Roadmap and live roster integration plan](documentation/ROADMAP.md)

## Disclaimer

This is an unofficial fan project. It is not affiliated with or endorsed by the NFL, its teams, or any data provider. Team and player names are used for identification only.

## Store, Draft Room and Free Agency

- **Single store** (`store/franchiseStore.ts`): `useReducer` in `App.tsx` owns one `FranchiseState` (exactly what the save system writes) plus two unsaved fields (weekly report, last refused action). Actions: `load`, `selectTeam`, `setView`, `patch` (the setter older screens still use), `advance`, `coachedGame`, `offseason` (resign, endResign, sign, release, wave, startDraft, draft, simDraft, tradePicks), `finishOffseason`, `signFreeAgent`. The reducer is pure and tested without a screen (`tests/store.test.ts`, three full years). A refused action leaves the state untouched and sets `actionError`. Team records are rebuilt from the season inside the reducer.
- **Draft Room** and **Free Agency** screens are now the real flow: the generated class and your real picks, pick trades (CPU accepts when it receives at least 110% of the value it gives), signing with cap and roster limit checks, in season signing at the floor price. Shared parts live in `components/offseason/`. The old Gemini draft advice and mock negotiation were removed from these two screens.
