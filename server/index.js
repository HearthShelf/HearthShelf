// HearthShelf backend - the app's own server beyond static nginx. Holds the AI
// provider key and the RMAB session server-side, identifies the caller via their
// ABS token, enforces per-user rate limits, and serves HearthShelf-specific
// features (QuestGiver, Discover, settings sync, RMAB requests, Audible search).
//
// This file is a thin dispatcher: it resolves the request context once, then
// offers the request to each feature route module in turn. Feature logic lives
// in server/routes/*; shared helpers in server/lib/*.
//
// Routes (nginx proxies /hs/* here):
//   /hs/questgiver/*  -> config, admin AI config, recommend, runs, health
//   /hs/discover/*    -> monthly AI shelf, feedback, popular signals
//   /hs/ratings       -> the caller's own 1-5 star book ratings
//   /hs/settings      -> per-user app settings sync
//   /hs/queue         -> per-user listening queue sync
//   /hs/social/*      -> cross-user leaderboard + finished counts + listening-now
//   /hs/notes         -> public + club notes (spoiler-gated)
//   /hs/clubs/*       -> book clubs (multi-book groups, per-book chat)
//   /hs/stats         -> the caller's computed listening stats (streak, week, ...)
//   /hs/narrators/*   -> narrator photos (HearthShelf-native; ABS has none)
//   /hs/parts/*       -> ready-made parts for very long single-file m4b books
//   /hs/readalong/*   -> sentence timings for Read with audio
//   /hs/plugins/*     -> add and remove plugins: Read with audio, Audio to text (admin)
//   /hs/rmab/*        -> ReadMeABook acquisition proxy
//   /hs/audible/*     -> HearthShelf's own Audible catalog search
//   /hs/audplexus/*   -> Audplexus library-sync diagnostics (admin)
//   /hs/integrations/config -> admin: edit RMAB/Audplexus/Audible connection
//   /hs/backups/*     -> admin: HearthShelf backups (list/run/config/restore)
//   /hs/archive/*     -> admin: .hsarchive full-server export + restore
//
// Integration connection settings (RMAB, Audplexus, Audible region) live in the
// integrations_config DB table, editable from Config > Integrations. Setting the
// matching env var (RMAB_URL / RMAB_LOGIN_TOKEN / AUDPLEXUS_URL / AUDPLEXUS_KEY /
// AUDIBLE_REGION) OVERRIDES the DB for that field and locks it in the UI. Same
// model for the QG_* / DISCOVER_ENABLED AI config. See server/integrations.js
// and server/config.js.
//
// Env: QG_PROVIDER, QG_MODEL, QG_API_KEY, QG_BASE_URL, QG_LIMIT, QG_ENABLED,
//      DISCOVER_ENABLED, QG_DATA_DIR, ABS_SERVER_URL (to validate the caller's
//      token), HS_MODE.

import http from 'node:http'
import { json } from './lib/http.js'
import { resolveContext } from './lib/context.js'
import { initDb, getServerId } from './db.js'
import { sweepArchiveTempFiles } from './lib/archive.js'
import { isProviderConfigured } from './providers.js'
import { handleQuestGiver } from './routes/questgiver.js'
import { handleDiscover } from './routes/discover.js'
import { handleSettings } from './routes/settings.js'
import { handleQueue } from './routes/queue.js'
import { handleQueueDebug } from './routes/queueDebug.js'
import { handleSeriesDebug } from './routes/seriesDebug.js'
import { handleDismissals } from './routes/dismissals.js'
import { handleSocial } from './routes/social.js'
import { handleNotes } from './routes/notes.js'
import { handleClubs } from './routes/clubs.js'
import { handleNotifications } from './routes/notifications.js'
import { handleRmab } from './routes/rmab.js'
import { handleAudible } from './routes/audible.js'
import { handleSubscriptions } from './routes/subscriptions.js'
import { handleAudplexus } from './routes/audplexus.js'
import { handleIntegrations } from './routes/integrations.js'
import { handleHosted } from './routes/hosted.js'
import { handleApps } from './routes/apps.js'
import { handleRuntime } from './routes/runtime.js'
import { handleServiceAccounts } from './routes/serviceAccounts.js'
import { handleDuplicates } from './routes/duplicates.js'
import { handleAvatars } from './routes/avatars.js'
import { handleNarrators } from './routes/narrators.js'
import { handleParts } from './routes/parts.js'
import { handleReadAlong } from './routes/readAlong.js'
import { handlePlugins } from './routes/plugins.js'
import { handleFinishedBooks } from './routes/finished-books.js'
import { handleRatings } from './routes/ratings.js'
import { handleRatingPrompts } from './routes/ratingPrompts.js'
import { handleSeriesSuggestions } from './routes/seriesSuggestions.js'
import { handleStats } from './routes/stats.js'
import { handleCompletions } from './routes/completions.js'
import { handleTelemetry } from './routes/telemetry.js'
import { provisionAio } from './lib/provision-aio.js'
import { hsDirectOnStartup } from './lib/hsdirect.js'
import { emailRelayOnStartup } from './lib/emailRelay.js'
import { startVersionReporting } from './lib/versionReport.js'
import { startLanReporting } from './lib/lanReport.js'
import { startTelemetryReporting } from './lib/telemetry.js'
import { handleJobs } from './routes/jobs.js'
import { handleBackups } from './routes/backups.js'
import { handleImport } from './routes/import.js'
import { handleExport } from './routes/export.js'
import { handleLogs } from './routes/logs.js'
import { startJobs } from './jobs/runner.js'
import { installConsoleCapture } from './lib/appLog.js'
import { healAdminCredentialOnStartup } from './lib/serviceCredential.js'
import { removeLegacyOpenId, waitForAbs } from './lib/legacyOpenId.js'

const PORT = process.env.QG_PORT || 8080

// Mirror console.warn/console.error into the Admin > Logs ring from the very
// first line, so container stdout and the Web UI log view never diverge (a raw
// console.warn would otherwise be visible in docker logs but invisible in the
// UI - which is how hosted provisioning failures went unnoticed). Install before
// any route or startup task runs.
installConsoleCapture()

// Never let a stray background rejection take the whole backend down. Most of our
// ABS-db reads and jobs are best-effort and already catch their own errors, but a
// missed one (e.g. a SQLITE_BUSY from ABS's db while it writes progress from
// another device) would otherwise become an unhandledRejection and, on modern
// Node, exit the process - which on the all-in-one image trips the supervisor and
// recycles the entire container. Log and keep serving instead; a recoverable DB
// timeout is not a reason to drop everyone's session.
process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('[hearthshelf] unhandled rejection (ignored, still serving):', reason)
})
// An uncaught EXCEPTION leaves the process in an undefined state, so we do NOT
// swallow it - we log it clearly and let it crash so the supervisor restarts
// cleanly. This just guarantees the reason is visible in the logs first.
process.on('uncaughtException', (err) => {
  // eslint-disable-next-line no-console
  console.error('[hearthshelf] uncaught exception (fatal):', err)
  process.exit(1)
})

// In hosted mode the SPA at app.hearthshelf.com calls this server cross-origin
// (it holds an ABS/grant bearer, not a cookie), so /hs/* must allow that one
// origin. Scoped to the configured origin, never '*', and credentials stay off
// since we use bearer tokens. Self-hosted (same-origin) mode sets nothing.
const APP_ORIGIN = (process.env.HS_APP_ORIGIN || 'https://app.hearthshelf.com').replace(/\/$/, '')

function applyCors(req, res) {
  // NOT gated on HS_MODE: a paired AIO/slim box (mode 'aio'/'slim', not 'hosted')
  // still serves cross-origin connect/grant calls from app.hearthshelf.com, so we
  // must answer the CORS preflight + set headers whenever the request comes from
  // the allowed app origin. Only that one origin is ever allowed (never '*').
  const origin = req.headers['origin']
  const allowed = origin && origin.replace(/\/$/, '') === APP_ORIGIN
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', APP_ORIGIN)
    res.setHeader('Vary', 'Origin')
    // X-Avatar-Source rides along on the avatar PUT (uploaded vs synced-from-Clerk).
    // A header the preflight does not list is rejected outright, which failed the
    // whole avatar request rather than just dropping the hint.
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Avatar-Source')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    res.setHeader('Access-Control-Max-Age', '86400')
  }
  // Short-circuit the preflight for an allowed origin, regardless of route/mode.
  if (allowed && req.method === 'OPTIONS') {
    res.writeHead(204)
    res.end()
    return true
  }
  return false
}

// Feature route modules, tried in order. Each returns true once it has handled
// (and responded to) the request, false to let the next module try.
const ROUTES = [
  handleRuntime,
  handleServiceAccounts,
  handleDuplicates,
  handleAvatars,
  handleNarrators,
  handleParts,
  handleReadAlong,
  handlePlugins,
  handleHosted,
  handleApps,
  handleQuestGiver,
  handleDiscover,
  handleSettings,
  handleQueueDebug,
  handleSeriesDebug,
  handleQueue,
  handleDismissals,
  handleSocial,
  handleNotes,
  handleClubs,
  handleNotifications,
  handleFinishedBooks,
  handleRatings,
  handleRatingPrompts,
  handleSeriesSuggestions,
  handleStats,
  handleCompletions,
  handleTelemetry,
  handleRmab,
  handleAudible,
  handleSubscriptions,
  handleAudplexus,
  handleIntegrations,
  handleJobs,
  handleBackups,
  handleImport,
  handleExport,
  handleLogs,
]

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')

  // CORS for the hosted SPA (and OPTIONS preflight short-circuit).
  if (applyCors(req, res)) return

  // Resolve the caller's context once. Handlers that require auth check for a
  // null ctx themselves (some routes, like /hs/questgiver/config, work
  // unauthenticated and just return less data).
  let ctx = null
  try {
    ctx = await resolveContext(req)
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[hearthshelf] context error:', err)
    return json(res, 500, { error: 'context_error' })
  }

  // A third-party app was recognised but refused - out of scope, or over its
  // rate limit. Answered here rather than inside each route so the refusal
  // cannot be skipped by a handler that forgets to check, and so a denied app
  // never reaches a route with a ctx that looks authenticated.
  if (ctx?.appDenied === 'insufficient_scope') {
    return json(res, 403, { error: 'insufficient_scope', required_scope: ctx.requiredScope })
  }
  if (ctx?.appDenied === 'rate_limited') {
    // Retry-After is a real header apps already understand - far better than a
    // bespoke error nobody handles.
    res.setHeader('Retry-After', String(ctx.retryAfter ?? 60))
    return json(res, 429, { error: 'rate_limited', retry_after: ctx.retryAfter ?? 60 })
  }

  try {
    for (const route of ROUTES) {
      if (await route(req, res, url, ctx)) return
    }
  } catch (err) {
    // Internal error text (paths, SQL, upstream addresses) stays in the log.
    // eslint-disable-next-line no-console
    console.error('[hearthshelf] request failed:', req.method, url.pathname, err)
    if (!res.headersSent) json(res, 500, { error: 'server_error' })
    return
  }

  json(res, 404, { error: 'not_found' })
})

// Initialise the database (schema + migrations + legacy JSON import) and our
// server identity before accepting traffic, so the first request never races
// table creation.
initDb()
  .then(async () => {
    void sweepArchiveTempFiles()
    const serverId = await getServerId()
    const configured = await isProviderConfigured()
    // All-in-one image: detect the bundled ABS's setup state on boot (is it
    // initialised yet?). Runs in the background so it never delays serving - the
    // SPA polls /hs/runtime and shows onboarding once ABS is ready. The admin
    // creates the root user from the wizard, not here. No-op on slim/hosted.
    void provisionAio()
    // If this AIO box was already paired with app.hearthshelf.com, refresh its
    // hs.direct certificate on boot so :443 keeps serving a valid cert (the IP
    // may have changed while it was down). No-op when not paired, opted out, or
    // not the AIO image. Background; never delays serving.
    void hsDirectOnStartup()
    // If paired, start the loopback SMTP relay so ABS can send e-reader books +
    // test mail through HearthShelf's shared Resend without its own SMTP. No-op
    // when unpaired or opted out. Background; never delays serving.
    void emailRelayOnStartup()
    // If paired, validate + self-heal the ABS admin credential (re-mint a durable
    // API key from the service account if the stored one is stale). Recovers boxes
    // carrying an old perishable session token without waiting for the next
    // invitee to fail. Waits for ABS first: on AIO it is still starting, and
    // asking too early reports a good credential as broken. Then clears the
    // OpenID settings early pairing left in ABS. Background; never delays serving.
    void waitForAbs().then(healAdminCredentialOnStartup).then(removeLegacyOpenId)
    // If paired, tell the control plane which version this box runs (startup +
    // weekly) so the hosted app can prompt the admin to update when it's behind.
    // Runs for every paired box regardless of mode. Background; never delays serving.
    void startVersionReporting()
    // If paired, register this box's LAN address so a phone on the same Wi-Fi can
    // still reach it when the box's own internet is down. Re-checked periodically
    // because DHCP can move the address without a restart, and a stale private IP
    // is actively harmful (clients would dial another device). Background; never
    // delays serving, and a no-op on hosts with no LAN (a cloud VPS).
    startLanReporting()
    // If the admin opted in, send anonymous usage stats (startup + weekly). No-op
    // when opted out (the default). Background; never delays serving.
    void startTelemetryReporting()
    // Schedule the background jobs (series-roster refresh, nightly). Manual "Run
    // now" is available from the admin Jobs panel. Timers are unref()'d.
    startJobs()
    server.listen(PORT, () => {
      // eslint-disable-next-line no-console
      console.log(
        `[hearthshelf] listening on :${PORT} (server ${serverId}, provider configured: ${configured})`,
      )
    })
  })
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[hearthshelf] failed to initialise:', err)
    process.exit(1)
  })
