// Series-follow suggestions: "You seem to like X - follow it?"
//
// A series is suggested to a reader when they have finished at least
// SERIES_SUGGEST_MIN_FINISHED books in it, do not follow it, and have not said
// no to it before. It must also have resolved against Audible (the series-roster
// job's seriesAsin), because a series follow keys on that ASIN - without it a Yes
// would have nothing to follow.
//
// Two surfaces read this: the Following page's Recommendations list (every
// current suggestion) and the daily job that puts at most one of them in the
// tray (see jobs/seriesSuggest.js). A No from either surface writes
// dismissed_at, which removes the series from both for good.

import { db, initDb } from '../db.js'
import { getFinishedSeriesCounts } from './absdb.js'
import { listSubscriptions, allSubscriptions } from './subscriptionsStore.js'
import { getSeriesRosterById } from './seriesRosterStore.js'
import { createNotification } from '../notifications.js'
import { notifyPrefsFor, shouldNotify } from './notificationPrefs.js'
import {
  SERIES_SUGGEST_MIN_FINISHED,
  SERIES_SUGGEST_NOTIFICATION_KIND,
  seriesSuggestTitle,
  seriesSuggestBody,
} from '@hearthshelf/core/lib/seriesSuggest'

/** Answers recorded for one user: Map<seriesId, { notifiedAt, dismissedAt }>. */
async function suggestionStates(serverId, userId) {
  await initDb()
  const r = await db.execute({
    sql: `SELECT series_id, notified_at, dismissed_at FROM series_suggestions
           WHERE server_id = ? AND user_id = ?`,
    args: [serverId, String(userId)],
  })
  const out = new Map()
  for (const row of r.rows) {
    out.set(String(row.series_id), {
      notifiedAt: row.notified_at == null ? null : Number(row.notified_at),
      dismissedAt: row.dismissed_at == null ? null : Number(row.dismissed_at),
    })
  }
  return out
}

/** True when one of `subs` is a follow of this series, by ABS id or Audible ASIN. */
function isFollowed(subs, seriesId, seriesAsin) {
  const asin = seriesAsin.toLowerCase()
  return subs.some(
    (s) =>
      s.kind === 'series' &&
      (s.absSeriesId === seriesId || (s.seriesAsin && s.seriesAsin.toLowerCase() === asin)),
  )
}

/** The newest roster book's cover, as the series' stand-in artwork. */
function rosterCover(roster) {
  const books = (roster?.books ?? []).filter((b) => b?.coverArtUrl)
  if (!books.length) return undefined
  const seq = (b) => {
    const n = Number.parseFloat(String(b.sequence ?? ''))
    return Number.isFinite(n) ? n : -1
  }
  const owned = books.filter((b) => b.owned)
  const pool = owned.length ? owned : books
  return pool.reduce((best, b) => (seq(b) > seq(best) ? b : best)).coverArtUrl
}

/** Turn finished-series rows into suggestions, dropping followed, declined and
 *  un-resolved series. Ordered by most books finished. */
async function buildSuggestions(rows, subs, states) {
  const out = []
  for (const row of rows) {
    const state = states.get(row.seriesId)
    if (state?.dismissedAt) continue
    const roster = await getSeriesRosterById(row.seriesId)
    const seriesAsin = roster?.seriesAsin
    if (!seriesAsin) continue
    if (isFollowed(subs, row.seriesId, seriesAsin)) continue
    out.push({
      suggestion: {
        absSeriesId: row.seriesId,
        seriesAsin,
        seriesTitle: roster.seriesTitle || row.name,
        author: row.author,
        coverArtUrl: rosterCover(roster),
        finishedCount: row.finishedCount,
      },
      notified: Boolean(state?.notifiedAt),
    })
  }
  out.sort(
    (a, b) =>
      b.suggestion.finishedCount - a.suggestion.finishedCount ||
      a.suggestion.seriesTitle.localeCompare(b.suggestion.seriesTitle),
  )
  return out
}

/** Every current suggestion for one reader (the Recommendations list). */
export async function listSeriesSuggestions(serverId, userId) {
  const rows = await getFinishedSeriesCounts(String(userId), SERIES_SUGGEST_MIN_FINISHED)
  if (!rows.length) return []
  const [subs, states] = await Promise.all([
    listSubscriptions(serverId, String(userId)),
    suggestionStates(serverId, userId),
  ])
  return (await buildSuggestions(rows, subs, states)).map((s) => s.suggestion)
}

/** Remove this reader's tray row for a series, whichever way it was answered. */
async function clearSuggestionNotification(serverId, userId, seriesId, seriesAsin) {
  await initDb()
  await db.execute({
    sql: `DELETE FROM notifications
           WHERE server_id = ? AND user_id = ? AND kind = ?
             AND (entity_id = ? OR (? IS NOT NULL AND lower(json_extract(data_json, '$.seriesAsin')) = ?))`,
    args: [
      serverId,
      String(userId),
      SERIES_SUGGEST_NOTIFICATION_KIND,
      String(seriesId ?? ''),
      seriesAsin ? String(seriesAsin).toLowerCase() : null,
      seriesAsin ? String(seriesAsin).toLowerCase() : null,
    ],
  })
}

/** The reader said no: never suggest this series again, and clear its tray row. */
export async function dismissSeriesSuggestion(serverId, userId, seriesId) {
  await initDb()
  await db.execute({
    sql: `INSERT INTO series_suggestions (server_id, user_id, series_id, dismissed_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT (server_id, user_id, series_id) DO UPDATE SET dismissed_at = excluded.dismissed_at`,
    args: [serverId, String(userId), String(seriesId), Date.now()],
  })
  await clearSuggestionNotification(serverId, userId, seriesId, null)
}

/** A series was followed (from the suggestion or anywhere else): its suggestion
 *  row in the tray has nothing left to ask. */
export async function onSeriesFollowed(serverId, userId, { absSeriesId, seriesAsin }) {
  if (!absSeriesId && !seriesAsin) return
  await clearSuggestionNotification(serverId, userId, absSeriesId ?? '', seriesAsin ?? null)
}

async function markNotified(serverId, userId, seriesId) {
  await db.execute({
    sql: `INSERT INTO series_suggestions (server_id, user_id, series_id, notified_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT (server_id, user_id, series_id) DO UPDATE SET notified_at = excluded.notified_at`,
    args: [serverId, String(userId), String(seriesId), Date.now()],
  })
}

async function hasOpenSuggestion(serverId, userId) {
  const r = await db.execute({
    sql: `SELECT 1 FROM notifications WHERE server_id = ? AND user_id = ? AND kind = ? LIMIT 1`,
    args: [serverId, String(userId), SERIES_SUGGEST_NOTIFICATION_KIND],
  })
  return Boolean(r.rows[0])
}

/**
 * The daily pass: for each reader, send at most ONE new suggestion to the tray -
 * the series they have finished the most books in that was never sent before.
 * One at a time on purpose: the first run after this ships would otherwise drop
 * a dozen suggestions on a long-time reader at once. The rest wait on the
 * Following page. A reader who still has an unanswered suggestion gets nothing
 * new until they answer it. Returns how many notifications were written.
 */
export async function sendSeriesSuggestions(serverId, { signal, logger } = {}) {
  await initDb()
  const rows = await getFinishedSeriesCounts(null, SERIES_SUGGEST_MIN_FINISHED)
  if (!rows.length) return 0

  const byUser = new Map()
  for (const r of rows) {
    const list = byUser.get(r.userId)
    if (list) list.push(r)
    else byUser.set(r.userId, [r])
  }
  const subsByUser = new Map()
  for (const s of await allSubscriptions(serverId)) {
    const list = subsByUser.get(s.userId)
    if (list) list.push(s)
    else subsByUser.set(s.userId, [s])
  }

  let sent = 0
  for (const [userId, userRows] of byUser) {
    if (signal?.aborted) break
    try {
      const prefs = await notifyPrefsFor(serverId, userId)
      if (!shouldNotify(prefs, SERIES_SUGGEST_NOTIFICATION_KIND, 'inApp')) continue
      if (await hasOpenSuggestion(serverId, userId)) continue
      const states = await suggestionStates(serverId, userId)
      const candidates = await buildSuggestions(userRows, subsByUser.get(userId) ?? [], states)
      const next = candidates.find((c) => !c.notified)?.suggestion
      if (!next) continue
      await createNotification(serverId, userId, {
        kind: SERIES_SUGGEST_NOTIFICATION_KIND,
        entityId: next.absSeriesId,
        title: seriesSuggestTitle(next.seriesTitle),
        body: seriesSuggestBody(next.finishedCount),
        data: next,
      })
      await markNotified(serverId, userId, next.absSeriesId)
      sent++
    } catch (err) {
      logger?.warn?.(`Series suggestion for ${userId}: ${String(err?.message ?? err)}`)
    }
  }
  return sent
}
