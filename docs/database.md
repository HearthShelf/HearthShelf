# Database

HearthShelf keeps a small amount of state that AudiobookShelf has no concept of
(its own app settings, QuestGiver AI config and history, request/feedback data).
That state lives in an **embedded SQLite database** managed by the QuestGiver
backend service (`server/`), not in the browser and not in ABS.

## Engine

- Driver: [`@libsql/client`](https://github.com/tursodatabase/libsql-client-ts)
  (libSQL - the SQLite engine Turso runs), used **embedded against a local file**.
- File: `${QG_DATA_DIR}/hearthshelf.db` (default `/app/data/hearthshelf.db`),
  on the same `hearthshelf-data` Docker volume as before. WAL mode is on so
  readers and the single writer don't block each other.
- Sessions, playback progress, and all library data stay in **ABS** - HearthShelf
  never duplicates them. This database is only for HearthShelf-specific state.

### Going distributed later (optional)

libSQL means the same code can point at a remote Turso primary instead of a
local file by setting `HS_DB_URL` (a `libsql://…` URL) and `HS_DB_TOKEN`. With
neither set, it falls back to the embedded file. Self-hosters never need this;
it exists only if HearthShelf is ever run as a central multi-instance service.

## Reading ABS's database (read-only)

For cross-user features ABS won't expose to non-admins through its REST API - the
**server leaderboard** and per-book **"finished by N people"** counts - the
backend reads ABS's own SQLite database (`absdatabase.sqlite`) directly and
**read-only**. All of that ABS-schema knowledge is isolated in
`server/lib/absdb.js`; nothing else touches ABS's tables, so a future ABS schema
change is a one-file fix.

- HearthShelf never queries ABS's live file. `server/lib/absReplica.js` copies
  it into `${QG_DATA_DIR}/abs-replica/` (opened read-only, under one short read
  lock) whenever it has changed, at most every 15s (`HS_ABS_REPLICA_REFRESH_MS`),
  adds the indexes our queries need, and every query reads that copy. ABS keeps
  its database in rollback-journal mode, where a reader blocks every write, and
  ABS crashes when a write waits too long. Querying the live file let one slow
  leaderboard or presence scan crash ABS. Now the most ABS can be kept waiting
  is one file copy. ABS stays the sole writer of its own database.
- The copy is a cache: never backed up or exported (data domain
  `abs-db-replica`), rebuilt from scratch on every boot.
- On the AIO image, ABS also starts with a longer lock wait
  (`abs-sqlite-busy-timeout.cjs`, `HS_ABS_SQLITE_BUSY_TIMEOUT_MS`, default 15s),
  so any brief lock makes it wait instead of crash, and the entrypoint restarts
  ABS in place if it exits (giving up after 5 exits in 2 minutes).
- Also on the AIO image, `abs-no-duplicate-items.cjs` stops ABS adding one
  folder twice. A full library scan (often requested by a download tool right
  after it drops a book in) adds folders from a list read minutes earlier, so a
  folder the watcher added meanwhile was added again. The guard re-checks the
  database right before each add. The slim image runs stock ABS, so clients
  also hide and clean up duplicates themselves.
- Path comes from `HS_ABS_DB_PATH` (default `/config/absdatabase.sqlite`). On the
  all-in-one image ABS's `/config` is already mounted in-container, so the default
  works with no extra config. On the slim image, mount ABS's config dir read-only
  (`abs-config:/abs-config:ro`) and point the env at the file.
- When the file isn't mapped (or can't be opened), the social API returns
  `{ available: false }` and the UI hides the leaderboard - no error.
- Privacy resolves per user from a **tri-state** `shareReadBooks` app setting:
  set (the user's own choice) always wins; unset means the user never chose, so
  the instance-wide **default** in `community_config` applies. Admins set that
  default under Config > Community (seeded from `COMMUNITY_DEFAULT_SHARE`, default
  on = opt-out). Changing it is retroactive for users who never chose, but never
  overrides an explicit choice. All of this reads `user_settings` /
  `community_config` from *our* database - no write ever reaches ABS.

## Schema

Created on boot via `CREATE TABLE IF NOT EXISTS` (see `server/db.js`):

| Table | Holds |
| --- | --- |
| `user_settings` | per-user app settings (theme, accent, sleep prefs, queue mode + auto-rules, reader typography…), **one row per key** with its own `updated_at`, scoped `account` (syncs everywhere) or `device` (per-install backup) - drives cross-device sync, see `docs/settings-sync.md` |
| `app_settings` | the superseded whole-blob settings table, left in place after the one-time fan-out into `user_settings` so a rollback is possible - nothing writes it |
| `connections` | the syncable bookshelf connection per user (ABS url + label; the per-user ABS key is server-side only and never sent to a client) |
| `listening_queue` | the user's up-next queue: the active item list (rebuilt in Auto/Playlist), the durable hand-queued `manual` list (drives Manual mode + the Auto `manual` rule), and playlist id - one row per ABS user id, see `docs/queue.md` |
| `ai_config` | the editable QuestGiver AI config (provider, model, key, rate limit, QuestGiver + Discover on/off) - single row; any `QG_*` / `DISCOVER_ENABLED` env var overrides its field |
| `integrations_config` | editable connections for external services (ReadMeABook url+token, Audplexus url+key, Audible region) - single row; any `RMAB_*` / `AUDPLEXUS_*` / `AUDIBLE_REGION` env var overrides its field |
| `community_config` | instance-wide community settings (leaderboard default sharing) - single row, seeded from `COMMUNITY_DEFAULT_SHARE` on first boot |
| `book_ratings` | the user's own 1-5 star rating per book - site-wide, **not** gated on Discover. Keyed by ABS item id, or `fb:<finished_books.id>` for an imported book the server doesn't own |
| `qg_feedback` | per-user Discover votes |
| `qg_monthly` | the per-user monthly AI shelf cache |
| `qg_runs` | per-user QuestGiver run history (last 30) |
| `popular_signals` | daily server-wide popular-item aggregate |
| `rate_limits` | durable per-user QuestGiver usage counts (survive restarts) |

## Config precedence (env overrides the DB, per field)

Two single-row tables hold editable config and follow the same rule, applied
**per field**: if a field's environment variable is set, that value is used and
**overrides the database** - the admin UI shows the field as read-only and
labeled "Set by environment". If the env var is unset, the editable database
value is used. So a deployment can pin individual values via env (e.g. the API
key in a secret store) while leaving everything else configurable in the UI.

An env var counts as "set" only when present and non-empty. Secrets (API keys,
the RMAB login token) are held server-side and never sent to the browser - the
admin UI only shows whether each is set, plus whether env is pinning it. To make
a field editable again, remove its env var and restart.

- `ai_config` - fields `QG_PROVIDER`, `QG_MODEL`, `QG_API_KEY`, `QG_BASE_URL`,
  `QG_LIMIT`, `QG_ENABLED`, `DISCOVER_ENABLED`; edited on the admin
  **QuestGiver** page. New installs start at `20/day` per user. Every AI call is
  also counted against a server-wide ceiling, `QG_SERVER_LIMIT` (env only,
  default `500/day`, `off` to disable), and each user may have one AI call in
  flight at a time. Calls are charged before the provider is contacted and are
  not refunded if it fails.
- `integrations_config` - fields `RMAB_URL`, `RMAB_LOGIN_TOKEN`,
  `AUDPLEXUS_URL`, `AUDPLEXUS_KEY`, `AUDIBLE_REGION`; edited on the admin
  **Integrations** page.

## Migration from the old JSON file

Earlier builds stored Discover state in `discover.json`. On first boot the
backend imports that file into the database (feedback, monthly shelves, popular
signals) and renames it to `discover.json.migrated`, so nothing is lost.

## Backups

Back up `hearthshelf.db` (and its `-wal` / `-shm` sidecars while the service is
stopped) the same way you back up ABS's own `absdatabase.sqlite`. Losing it only
costs HearthShelf-specific state - your library, progress, and sessions are safe
in ABS.
