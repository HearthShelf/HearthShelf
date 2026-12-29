// The data-domain registry - the single declarative map of every piece of
// HearthShelf-owned state (tables in hearthshelf.db, file trees under
// QG_DATA_DIR) and what each lifecycle surface must do with it. Backups, the
// per-user export, and the merge engine all walk this list instead of a
// hand-maintained one, so they can never silently drift out of date as features
// are added. See docs/data-lifecycle/data-inventory.md section 5.
//
// The boot assertion (assertDomainsCoverSchema) diffs the real sqlite_master
// tables against the union of every domain's `tables` plus INTERNAL_TABLES. An
// unregistered table throws at boot in dev and logs an error in production, so
// adding a table without a lifecycle decision becomes impossible to do silently.
//
// A domain entry:
//   key           - stable id (kebab-case), used in manifests + reports
//   tables        - the hearthshelf.db tables it owns (drives the boot diff)
//   files         - null, or { root, pattern } for a file tree on the data volume
//   scope         - 'user' | 'server' | 'instance' (who the rows belong to)
//   secretColumns - { table: [column, ...] } - stripped from per-user exports
//   backup        - 'always' (snapshot it) | 'derived' (re-derivable but still
//                   snapshotted for convenience) | 'never' (control-plane etc.)
//   userExport    - true if it appears in a user's "export my data"
//   merge         - 'union' | 'lww' | 'skip' | 'custom' (Phase 4 uses this)
//   itemRefs      - columns holding ABS library-item ids (need re-map on merge)
//   userRefs      - 'key' (the user_id key column) or explicit [columns]

export const DATA_DOMAINS = [
  {
    key: 'server-identity',
    tables: ['server_identity'],
    files: null,
    scope: 'instance',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip', // identity is per-install; never merged
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'user-settings',
    tables: ['user_settings', 'app_settings'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'lww', // per-key last-writer-wins (app_settings is legacy, never merged)
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'connections',
    tables: ['connections'],
    files: null,
    scope: 'user',
    secretColumns: { connections: ['abs_user_key'] },
    backup: 'always',
    userExport: false, // holds a per-user ABS secret; export is the secret-free surface
    merge: 'lww',
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'listening-queue',
    tables: ['listening_queue'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'lww',
    itemRefs: [],
    userRefs: 'key',
  },
  {
    // Per-user "not right now" dismissals of series/books from Auto sources.
    // Like listening-queue: user-scoped preference data referencing ABS entity
    // ids in a plain column (not re-keyed here, same as the queue's JSON ids).
    key: 'auto-dismissals',
    tables: ['auto_dismissals'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'union', // additive hide-list; unioning across merged installs is safe
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'avatars',
    tables: ['avatars'],
    files: { root: 'avatars', pattern: '<server_id>_<user_id>.<ext>' },
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: false, // the image is the user's, but export is JSON; file export TBD
    merge: 'custom', // file re-key on merge (rename <server>_<user>.<ext>)
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'narrator-images',
    tables: ['narrator_images'],
    files: { root: 'narrators', pattern: '<server_id>_<name_key>.<ext>' },
    scope: 'server',
    secretColumns: {},
    backup: 'derived', // re-derivable by the series-roster job; snapshot for convenience
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'finished-books',
    tables: ['finished_books'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'union', // reading history exists nowhere else; union on the UNIQUE key
    itemRefs: ['finished_books.library_item_id'],
    userRefs: 'key',
  },
  {
    // Its own domain rather than part of 'discover', so ratings are still backed
    // up, exported, and merged on an install with Discover switched off.
    key: 'book-ratings',
    tables: ['book_ratings'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always', // the user's own score exists nowhere else - ABS has no rating
    userExport: true,
    merge: 'custom', // item_key needs an item re-map, except 'fb:'-prefixed stub keys
    itemRefs: ['book_ratings.item_key'],
    userRefs: 'key',
  },
  {
    // note_mentions and note_reactions ride with the notes they annotate: a
    // mention is part of the note record (who it addressed, and whether that has
    // been delivered yet), and a reaction is a per-user tally on it. Exporting
    // or restoring notes without them would lose undelivered mentions, orphan
    // the delivered ones, and drop every like.
    key: 'book-notes',
    tables: ['book_notes', 'note_mentions', 'note_reactions'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'union',
    itemRefs: [
      'book_notes.library_item_id',
      'note_mentions.library_item_id',
      'note_reactions.library_item_id',
    ],
    userRefs: 'key',
  },
  {
    key: 'clubs',
    tables: ['clubs', 'club_books', 'club_members'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'custom', // club_books.library_item_id needs item re-map; members need user re-map
    itemRefs: ['club_books.library_item_id'],
    userRefs: ['clubs.created_by', 'club_books.added_by', 'club_members.user_id'],
  },
  {
    // Pending invitations are server-local actionable state. They are backed up
    // with the box but deliberately not merged into another server, where the
    // referenced club/user identities may no longer exist.
    key: 'club-invites',
    tables: ['club_invites'],
    files: null,
    scope: 'server',
    secretColumns: { club_invites: ['invitee_email'] },
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['club_invites.inviter_user_id', 'club_invites.invitee_user_id'],
  },
  {
    // Notification history is personal and may reference ephemeral actionable
    // state, so it is exported/backed up but not merged across server installs.
    key: 'notifications',
    tables: ['notifications'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'skip',
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'discover',
    tables: ['qg_feedback', 'qg_monthly', 'qg_runs'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true,
    merge: 'lww', // Discover/QuestGiver state; low stakes
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'aggregates',
    tables: ['popular_signals', 'series_roster'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'derived',
    userExport: false,
    merge: 'skip', // re-derivable aggregates; never merged
    itemRefs: [],
    userRefs: [],
  },
  {
    // Durable daily listening history (the stats-snapshot job's output). Server
    // scope: the job rebuilds every user's recent days from ABS, so it's
    // re-derivable (backup 'derived') and never merged - a migrated box just
    // re-snapshots. userRefs names the user_id column for completeness even
    // though merge is skip. Not exported (it re-derives from ABS on the new box).
    key: 'stats-history',
    tables: ['stats_daily'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'derived',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['stats_daily.user_id'],
  },
  {
    // Per-(user, book) completion counter (the re-read/re-listen tracker). ABS
    // overwrites finishedAt on a re-finish and keeps no count, so once HS has
    // counted a completion it is NOT re-derivable from ABS (unlike the
    // re-derivable stats_daily) - backed up in FULL. Not merged: ABS user AND
    // media ids differ across installs, so a migrated box just starts counting
    // afresh from the new server's finish state. Not exported yet (reveal
    // deferred, like achievements). userRefs names the user_id column; media_item_id
    // is an ABS item ref that would need re-map IF this were ever merged (it isn't).
    // "Skip rating" choices. Small and user-owned: losing them would make the
    // app re-ask about books the reader already declined, which is exactly the
    // nag the table exists to prevent - so it is backed up. Not merged (ABS item
    // ids differ across installs) and not exported (an internal suppression
    // record, not something the reader authored).
    key: 'rating-prompt-skips',
    tables: ['rating_prompt_skips'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: ['rating_prompt_skips.item_key'],
    userRefs: ['rating_prompt_skips.user_id'],
  },
  {
    // Series-follow suggestion answers ("No thanks" + which were already sent to
    // the tray). Backed up for the same reason as rating-prompt-skips: losing it
    // re-suggests series the reader already declined. Not merged (ABS series ids
    // differ across installs) and not exported (a suppression record).
    key: 'series-suggestions',
    tables: ['series_suggestions'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['series_suggestions.user_id'],
  },
  {
    key: 'book-completions',
    tables: ['book_completions'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['book_completions.user_id'],
  },
  {
    // Finishes a listener chose not to count. Their own decision, not derivable
    // from anything, so it is always backed up.
    key: 'uncounted-finishes',
    tables: ['uncounted_finishes'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['uncounted_finishes.user_id'],
  },
  {
    // Achievement unlocks. HS owns these; an unlock's timestamp is not
    // re-derivable if history is trimmed, so it's backed up in FULL (unlike the
    // re-derivable stats_daily). Not merged - ABS user ids differ across installs,
    // so unlocks are re-evaluated on the new box by the snapshot job. No user
    // export yet (billing/reveal deferred).
    key: 'achievements',
    tables: ['user_achievements'],
    files: null,
    scope: 'server',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['user_achievements.user_id'],
  },
  {
    // Who requested each ReadMeABook download. Request ids belong to the RMAB
    // instance, so the rows mean nothing on another box: skip on merge.
    key: 'rmab-request-owners',
    tables: ['rmab_request_owners'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: ['rmab_request_owners.user_id'],
  },
  {
    key: 'rate-limits',
    tables: ['rate_limits'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip', // resetting counts on migration is fine
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'backup-config',
    tables: ['backup_config'],
    files: null,
    scope: 'instance',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'community-config',
    tables: ['community_config'],
    files: null,
    scope: 'instance',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'ai-config',
    tables: ['ai_config'],
    files: null,
    scope: 'instance',
    secretColumns: { ai_config: ['api_key', 'base_url'] },
    backup: 'always',
    userExport: false,
    merge: 'skip', // env-overrides-DB; instance policy
    itemRefs: [],
    userRefs: [],
  },
  {
    // OAuth state owned by the official Copilot CLI. It may contain a live
    // account credential when the container has no system credential vault, so
    // it stays instance-local and is deliberately excluded from backups and
    // exports. A restored instance asks the admin to reconnect GitHub.
    key: 'copilot-auth',
    tables: [],
    files: { root: 'copilot', pattern: 'Official Copilot CLI state' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    // Ready-made parts of very long single-file audiobooks (routes/parts.js),
    // stream-copied from the ABS library into parts-cache/. A pure cache: it
    // is rebuilt on demand from the library and can be tens of GB, so it is
    // never backed up, exported or merged.
    key: 'audio-parts-cache',
    tables: [],
    files: { root: 'parts-cache', pattern: '<item_id>_<plan_key>/<index>.m4a' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    // Read with audio sentence timings (lib/readAlongStore.js), one file per book,
    // and what happened to each book (lib/readAlongState.js). Made from the library's
    // own ebook and audio, so they can be made again.
    key: 'read-along-timings',
    tables: [],
    files: { root: 'readalong', pattern: '<item_id>.json' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    // The program and speech model Read with audio downloads (lib/readAlongTool.js),
    // plus its working files. Fetched again by adding the feature again.
    key: 'read-along-tool',
    tables: [],
    files: { root: 'readalong-tool', pattern: 'estie-<version>, home/, work/' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    // Which audiobooks Audio to text was asked for and how each went
    // (lib/audioTextState.js). The ebooks it writes are files in the library.
    key: 'audio-text-state',
    tables: [],
    files: { root: 'audiotext', pattern: '.state.json' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    // The program and speech model Audio to text downloads (lib/audioTextTool.js),
    // plus its working files.
    key: 'audio-text-tool',
    tables: [],
    files: { root: 'audiotext-tool', pattern: 'sherpa-onnx-<version>/, model/, work/' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    // A private copy of AudiobookShelf's own database (lib/absReplica.js) that
    // the social/stats queries read instead of ABS's live file. Rebuilt from ABS
    // every few seconds, and it is ABS's data, so it is never backed up,
    // exported or merged.
    key: 'abs-db-replica',
    tables: [],
    files: { root: 'abs-replica', pattern: 'abs-<timestamp>-<seq>.sqlite' },
    scope: 'instance',
    secretColumns: {},
    backup: 'never',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'integrations-config',
    tables: ['integrations_config'],
    files: null,
    scope: 'instance',
    secretColumns: { integrations_config: ['rmab_login_token', 'audplexus_key'] },
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'hosted-config',
    tables: ['hosted_config'],
    files: null,
    scope: 'instance',
    // Pairing identity - see the hosted caveat in data-inventory.md. Backed up so
    // a replacement box re-attaches cleanly, plainly flagged as a secret.
    secretColumns: { hosted_config: ['server_secret', 'abs_admin_token'] },
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'hosted-user-keys',
    tables: ['hosted_user_keys'],
    files: null,
    scope: 'server',
    secretColumns: { hosted_user_keys: ['abs_api_key'] },
    backup: 'derived', // a cache; safe to drop and re-mint
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'app-connections',
    tables: ['app_installations', 'app_intro_jtis', 'app_rate_buckets'],
    files: null,
    scope: 'server',
    // The app's ABS key and its refresh-token hashes are the credential an
    // authorized third-party app lives on - flagged so a backup never leaks them
    // in the clear.
    secretColumns: { app_installations: ['abs_api_key', 'refresh_hash', 'prev_hash'] },
    // Backed up: losing these silently disconnects every app the user connected,
    // with no signal beyond things quietly stopping. Restoring is cheaper than
    // asking every user to notice and re-authorize.
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'service-accounts',
    tables: ['service_accounts'],
    files: null,
    scope: 'instance',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip', // ABS user ids change across installs; re-resolved after migration
    itemRefs: [],
    userRefs: [],
  },
  {
    // HearthShelf-only grants (e.g. 'cleanDuplicates') an admin gave a user.
    // Policy, not the user's own data: backed up, never exported or merged, since
    // a grant made on one server says nothing about trust on another.
    key: 'user-permissions',
    tables: ['hs_user_permissions'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: 'key',
  },
  {
    key: 'provisioning',
    tables: ['provisioning'],
    files: null,
    scope: 'instance',
    secretColumns: { provisioning: ['root_password'] },
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'telemetry-config',
    tables: ['telemetry_config'],
    files: null,
    scope: 'instance',
    secretColumns: {},
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: [],
  },
  {
    key: 'hardcover-accounts',
    tables: ['hardcover_accounts'],
    files: null,
    scope: 'user',
    secretColumns: { hardcover_accounts: ['token'] },
    backup: 'always',
    userExport: false, // holds a per-user PAT; export is secret-free
    merge: 'lww',
    itemRefs: [],
    userRefs: 'key',
  },
  {
    // Release subscriptions: the books/series a user follows for notifications.
    // The awaited book's identifiers are Audible ASINs (asin / series_asin), not
    // ABS library-item ids, so there are no itemRefs to re-map on merge.
    key: 'release-subscriptions',
    tables: ['subscriptions'],
    files: null,
    scope: 'user',
    secretColumns: {},
    backup: 'always',
    userExport: true, // the user's own follow list
    merge: 'union', // hand-picked follows from each device combine
    itemRefs: [],
    userRefs: 'key',
  },
  {
    // Expo push tokens per user+device. Device-specific and sensitive (a push
    // token targets a physical device), so never exported and never merged - each
    // device re-registers its own token on launch.
    key: 'push-tokens',
    tables: ['push_tokens'],
    files: null,
    scope: 'user',
    secretColumns: { push_tokens: ['token'] },
    backup: 'always',
    userExport: false,
    merge: 'skip',
    itemRefs: [],
    userRefs: 'key',
  },
]

// Tables that belong to no lifecycle domain by design: operational history and
// the job-log stream, plus the merge engine's own report log. They are backed up
// as part of the whole-DB snapshot (the backup copies the file, not per-domain),
// but they are never merged or exported, so they get an allowlist entry instead
// of a domain. Keeping this list explicit is the point: a NEW table must be a
// conscious choice between a domain and this allowlist, never an accident.
export const INTERNAL_TABLES = ['job_runs', 'job_run_logs', 'import_reports']

// The set of every table the registry knows about (domains + internal allowlist).
function knownTables() {
  const set = new Set(INTERNAL_TABLES)
  for (const d of DATA_DOMAINS) for (const t of d.tables) set.add(t)
  return set
}

// The file trees any domain declares, for the backup service to include.
export function backupFileRoots() {
  const roots = []
  for (const d of DATA_DOMAINS) {
    if (d.files && d.backup !== 'never') roots.push(d.files.root)
  }
  return roots
}

// Boot assertion: every real table must be registered. Called once from initDb
// after the schema is created. `sqliteMasterTables` is the list of table names
// from sqlite_master. In dev (NODE_ENV !== 'production') an unregistered table
// throws so it's caught before commit; in production it logs an error so a box
// still boots (a backup that misses a new table is bad, but a box that won't
// start is worse). SQLite's own internal tables (sqlite_*) are ignored.
export function assertDomainsCoverSchema(sqliteMasterTables) {
  const known = knownTables()
  const unregistered = sqliteMasterTables.filter((t) => !t.startsWith('sqlite_') && !known.has(t))
  if (unregistered.length === 0) return { ok: true, unregistered: [] }

  const msg =
    `[dataDomains] Unregistered table(s) in hearthshelf.db: ${unregistered.join(', ')}. ` +
    `Every table must be declared in server/lib/dataDomains.js (a DATA_DOMAINS entry) ` +
    `or the INTERNAL_TABLES allowlist. See docs/data-lifecycle/data-inventory.md.`
  if (process.env.NODE_ENV === 'production') {
    // eslint-disable-next-line no-console
    console.error(msg)
    return { ok: false, unregistered }
  }
  throw new Error(msg)
}

export function getDomain(key) {
  return DATA_DOMAINS.find((d) => d.key === key) ?? null
}
