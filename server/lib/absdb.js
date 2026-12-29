// Read-only accessor for AudiobookShelf's own SQLite database.
//
// ABS gates all cross-user data behind admin in its REST API, so a leaderboard
// every user can see can't be built on the API without a standing admin token.
// Instead we read absdatabase.sqlite directly, READ-ONLY, and aggregate here.
// This is the ONLY place that knows ABS's internal schema - keep all ABS table
// and column knowledge in this file so a future ABS migration is a one-file fix.
//
// We never write to this database, and our queries never run against the live
// file: they read a private, indexed copy refreshed in the background (see
// absReplica.js for why - a slow read on ABS's file can crash ABS). ABS stays
// the sole writer of its own data.
//
// Env: HS_ABS_DB_PATH (default /config/absdatabase.sqlite). On the all-in-one
// image ABS's /config is already mounted in-container, so the default just
// works. On slim, the admin mounts ABS's config dir read-only and points this
// env at the file. When the file is absent the social features simply hide.

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { appLog } from './appLog.js'
import { createAbsReplica } from './absReplica.js'
import { DB_DIR } from '../db.js'
import { countedOnlySql } from './uncountedFinishes.js'

const ABS_DB_PATH = process.env.HS_ABS_DB_PATH || '/config/absdatabase.sqlite'

const replica = createAbsReplica({
  sourcePath: ABS_DB_PATH,
  dir: path.join(DB_DIR, 'abs-replica'),
  refreshMs: Number(process.env.HS_ABS_REPLICA_REFRESH_MS) || undefined,
})

// The read-only client every query below uses: the newest copy of ABS's
// database, or null when the file isn't mounted (the features then hide).
function ensureClient() {
  return replica.client()
}

// Pick up a write just made through ABS's API, so the next read shows it. The
// first pass may join a copy already under way (taken before the write), so a
// second one settles it; it is a no-op when nothing changed.
export async function refreshAbsDb() {
  await replica.refresh()
  await replica.refresh()
  cache.clear()
}

// Is the ABS database present and queryable?
export async function absDbAvailable() {
  const c = await ensureClient()
  if (!c) return false
  try {
    await c.execute('SELECT 1')
    return true
  } catch {
    return false
  }
}

// --- Import-source reader (Phase 4 merge engine) -------------------------
//
// The merge engine reads a whole ABS install's users + library + progress +
// bookmarks, either from a LIVE server's own db (this module's client) or from a
// backup's extracted absdatabase.sqlite. Both go through the same read-only
// technique and the same queries, so all ABS-schema knowledge stays in this one
// file. openAbsDbReadonly() opens an ARBITRARY sqlite path read-only (for backup
// sources); readImportInventory() runs the inventory against any such client.

// Open any absdatabase.sqlite file read-only (query_only = ON). Caller closes it.
// Used for backup-zip sources (a temp-extracted db), separate from this module's
// long-lived client for the configured live db.
export async function openAbsDbReadonly(dbPath) {
  const c = createClient({ url: pathToFileURL(dbPath).toString() })
  await c.execute('PRAGMA query_only = ON')
  await c.execute('PRAGMA busy_timeout = 5000')
  return c
}

// Read the full import inventory from an ABS db client. Returns:
//   { users, items, progress, bookmarks }
// - users:   { id, username, email, type, isActive }
// - items:   { libraryItemId, mediaId, title, author, asin, isbn, ino, isPodcast }
//            (books get asin/isbn/author from the books table; podcasts flagged)
// - progress:{ userId, mediaItemId, mediaItemType, isFinished, finishedAt,
//              currentTime, ebookLocation, ebookProgress,
//              hideFromContinueListening, lastUpdate }
// - bookmarks: { userId, libraryItemId, time, title, createdAt } (from users.bookmarks JSON)
// finishedAt / updatedAt are Sequelize DATEs (ISO strings); we convert to epoch ms.
export async function readImportInventory(client) {
  const c = client
  const toMs = (v) => {
    if (v == null) return null
    const n = typeof v === 'number' ? v : Date.parse(String(v))
    return Number.isFinite(n) ? n : null
  }

  // Users.
  const usersRes = await c.execute(`SELECT id, username, email, type, isActive FROM users`)
  const users = usersRes.rows.map((r) => ({
    id: String(r.id),
    username: r.username != null ? String(r.username) : '',
    email: r.email != null ? String(r.email) : null,
    type: r.type != null ? String(r.type) : 'user',
    isActive: r.isActive == null ? true : Boolean(r.isActive),
  }))

  // Library items joined to books for asin/isbn/author. Author is the first
  // author name via the bookAuthors join table; a LEFT JOIN keeps items with no
  // author. Podcasts have no book row (b.id null) - flagged isPodcast.
  const itemsRes = await c.execute(
    `SELECT li.id AS libraryItemId, li.mediaId AS mediaId, li.mediaType AS mediaType,
            li.ino AS ino, li.title AS liTitle,
            b.title AS bookTitle, b.asin AS asin, b.isbn AS isbn,
            (SELECT a.name FROM authors a
               JOIN bookAuthors ba ON ba.authorId = a.id
              WHERE ba.bookId = b.id LIMIT 1) AS author
       FROM libraryItems li
       LEFT JOIN books b ON b.id = li.mediaId`,
  )
  const items = itemsRes.rows.map((r) => ({
    libraryItemId: String(r.libraryItemId),
    mediaId: r.mediaId != null ? String(r.mediaId) : '',
    title: String(r.bookTitle ?? r.liTitle ?? ''),
    author: r.author != null ? String(r.author) : null,
    asin: r.asin != null && String(r.asin) !== '' ? String(r.asin) : null,
    isbn: r.isbn != null && String(r.isbn) !== '' ? String(r.isbn) : null,
    ino: r.ino != null && String(r.ino) !== '' ? String(r.ino) : null,
    isPodcast: String(r.mediaType) === 'podcast',
  }))

  // Progress rows. lastUpdate from updatedAt (epoch ms).
  const progRes = await c.execute(
    `SELECT userId, mediaItemId, mediaItemType, isFinished, finishedAt, currentTime, duration,
            ebookLocation, ebookProgress, hideFromContinueListening, updatedAt
       FROM mediaProgresses`,
  )
  const progress = progRes.rows.map((r) => ({
    userId: String(r.userId),
    mediaItemId: String(r.mediaItemId),
    mediaItemType: r.mediaItemType != null ? String(r.mediaItemType) : 'book',
    isFinished: Boolean(r.isFinished),
    finishedAt: toMs(r.finishedAt),
    currentTime: Number(r.currentTime) || 0,
    duration: Number(r.duration) || 0,
    ebookLocation: r.ebookLocation != null ? String(r.ebookLocation) : null,
    ebookProgress: r.ebookProgress != null ? Number(r.ebookProgress) : null,
    hideFromContinueListening: Boolean(r.hideFromContinueListening),
    lastUpdate: toMs(r.updatedAt) ?? 0,
  }))

  // Bookmarks live as a JSON array on each user row.
  const bmRes = await c.execute(
    `SELECT id AS userId, bookmarks FROM users WHERE bookmarks IS NOT NULL`,
  )
  const bookmarks = []
  for (const r of bmRes.rows) {
    let arr = null
    try {
      arr = JSON.parse(String(r.bookmarks ?? '[]'))
    } catch {
      arr = null
    }
    if (!Array.isArray(arr)) continue
    for (const b of arr) {
      if (!b?.libraryItemId) continue
      bookmarks.push({
        userId: String(r.userId),
        libraryItemId: String(b.libraryItemId),
        time: Number(b.time) || 0,
        title: b.title != null ? String(b.title) : '',
        createdAt: toMs(b.createdAt),
      })
    }
  }

  return { users, items, progress, bookmarks }
}

// Read THIS server's own inventory (the merge target) via the configured
// read-only client. Returns null when the ABS db isn't mounted (the import
// feature then reports unavailable, like the social features).
export async function readTargetInventory() {
  const c = await ensureClient()
  if (!c) return null
  return readImportInventory(c)
}

// --- Small in-memory TTL cache -------------------------------------------
//
// playbackSessions has NO secondary indexes and the db is read-only (we cannot
// add any), so the leaderboard/finished-users scans are relatively expensive.
// A short TTL cache keyed by function+args collapses bursts (a Stats page load,
// a shelf render) into one scan. Returns clones are unnecessary - callers treat
// results as read-only.
const CACHE_TTL_MS = 45 * 1000
// Bound the cache so caller-controlled key material (id lists, item ids) can't
// grow it without limit over the process lifetime. Well above the working set a
// few concurrent Stats/shelf renders produce; entries also expire by TTL.
const CACHE_MAX_ENTRIES = 500
const cache = new Map() // key -> { at, value }

async function cached(key, produce) {
  const hit = cache.get(key)
  const now = Date.now()
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.value
  const value = await produce()
  cache.set(key, { at: now, value })
  // Sweep expired entries, then evict oldest-first until under the cap. Map
  // preserves insertion order, so the first keys are the oldest inserts.
  for (const [k, v] of cache) {
    if (now - v.at >= CACHE_TTL_MS) cache.delete(k)
  }
  if (cache.size > CACHE_MAX_ENTRIES) {
    const overflow = cache.size - CACHE_MAX_ENTRIES
    let removed = 0
    for (const k of cache.keys()) {
      if (removed >= overflow) break
      cache.delete(k)
      removed++
    }
  }
  return value
}

// --- Leaderboard windowing ------------------------------------------------
//
// Windows are lexicographic string compares against ABS's own date columns
// (its userStats.js does the same). playbackSessions.date is a plain
// 'YYYY-MM-DD' TEXT column; mediaProgresses.finishedAt is a Sequelize DATE
// stored as text. A plain 'YYYY-MM-DD' cutoff compares correctly against any
// ISO-ish stored format ('2026-07-02...' >= '2026-06-25'), so we NEVER call
// SQLite datetime() on these columns - that would break on the DATE text shape.
//
// windowsAvailable is gated on a one-time probe of a real finishedAt value: if
// the stored text doesn't start with YYYY-MM-DD, we can't trust the compare and
// fall back to serving all-time only. Probed lazily on the first windowed call.
let windowsAvailable = null // null = not yet probed

export function getWindowsAvailable() {
  // Callers (the route) want a definite boolean; treat "not probed yet" as
  // available so the first request doesn't have to await the probe here (the
  // probe runs inside getLeaderboard, which sets this before the route reads it).
  return windowsAvailable !== false
}

// Week starts Sunday, matching the DAY_LABELS order the stats UIs render.
const WEEK_STARTS_ON = 0

// 'YYYY-MM-DD' for a Date's LOCAL calendar day. Deliberately not toISOString(),
// which would shift the day across the UTC boundary for any non-UTC server.
function localDateKey(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// 'YYYY-MM-DD' cutoff for the start of the current CALENDAR period, or null for
// all-time. These are calendar periods, not rolling windows: 'month' is the 1st
// of the current month and 'week' is the most recent week start - "this month"
// and "last 30 days" are different metrics and the UI pills say the former.
//
// The cutoff is a LOCAL calendar date because that is the only granularity both
// windowed columns share: playbackSessions.date is a plain 'YYYY-MM-DD' TEXT
// day with no time component, so an instant-precise cutoff is not expressible
// against it. Comparing a local day key to those columns can therefore be off
// by at most one boundary day on a server far from UTC - accepted, since the
// alternative (a UTC instant) is wrong for every day of the period, not one.
function windowCutoff(window) {
  const now = new Date()
  if (window === 'month') {
    return localDateKey(new Date(now.getFullYear(), now.getMonth(), 1))
  }
  if (window === 'week') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const back = (start.getDay() - WEEK_STARTS_ON + 7) % 7
    start.setDate(start.getDate() - back)
    return localDateKey(start)
  }
  return null
}

// Probe one real finishedAt to confirm the stored text is lexicographic-safe.
// Runs at most once (result cached in windowsAvailable). Any failure -> assume
// unavailable so we serve all-time only rather than a wrong windowed result.
async function probeWindowFormat(c) {
  if (windowsAvailable !== null) return windowsAvailable
  try {
    const res = await c.execute(`
      SELECT finishedAt FROM mediaProgresses
      WHERE finishedAt IS NOT NULL
      LIMIT 1
    `)
    const sample = res.rows[0]?.finishedAt
    // No finished rows at all: nothing to compare against, but the column shape
    // is fine to window on. Treat as available.
    if (sample == null) return (windowsAvailable = true)
    return (windowsAvailable = /^\d{4}-\d{2}-\d{2}/.test(String(sample)))
  } catch {
    return (windowsAvailable = false)
  }
}

// Leaderboard rows: per ABS user, how many books they've finished and how many
// seconds they've spent listening to books. Guests and inactive users are left
// out of BOTH queries. The two grouped queries (finished counts, listening
// totals) are merged into ONE user set keyed by userId, so a user with listening
// time but zero finishes (or finishes but no recorded sessions) still appears -
// the earlier code built entries only from the finished query and silently
// dropped listen-only users.
//
// `window`: 'week' (current calendar week, from Sunday), 'month' (current
// calendar month, from the 1st), or 'all' (default). Period starts are server
// LOCAL calendar dates - see windowCutoff. Windowing is a lexicographic compare
// against ABS's date columns; if the boot-time format probe fails, we serve
// all-time regardless of
// the requested window (the route reads getWindowsAvailable() to tell the UI).
//
// Returns the FULL ranked set (no display LIMIT) so the route can privacy-filter
// BEFORE truncating to the top N - otherwise opted-out users would consume slots
// and the caller's own row could fall off the visible page. User counts are
// small; an internal safety cap (2000) guards against a pathological instance.
// Returns [] on any failure so callers can treat "unavailable" and "empty" alike.
const LEADERBOARD_INTERNAL_CAP = 2000
export async function getLeaderboard({ window = 'all' } = {}) {
  const c = await ensureClient()
  if (!c) return []
  return cached(`leaderboard:${window}`, async () => {
    try {
      let cutoff = null
      if (window === 'week' || window === 'month') {
        // Probe once; if the stored date text isn't lexicographic-safe, fall
        // back to all-time (cutoff stays null).
        if (await probeWindowFormat(c)) cutoff = windowCutoff(window)
      } else {
        // 'all' still needs windowsAvailable set for the route's echo, but only
        // if it hasn't been probed yet - a cheap no-op when it has.
        await probeWindowFormat(c)
      }

      const countedOnly = await countedOnlySql()
      // The user join (with guest/inactive exclusion) is applied to BOTH queries
      // so the merged set only ever contains eligible users.
      const finishedSql = cutoff
        ? `
        SELECT u.id AS userId, u.username AS username, COUNT(*) AS booksFinished
        FROM mediaProgresses mp
        JOIN users u ON u.id = mp.userId
        WHERE mp.isFinished = 1
          AND mp.mediaItemType = 'book'
          AND mp.finishedAt >= ?
          AND u.type != 'guest'
          AND u.isActive = 1${countedOnly}
        GROUP BY u.id
      `
        : `
        SELECT u.id AS userId, u.username AS username, COUNT(*) AS booksFinished
        FROM mediaProgresses mp
        JOIN users u ON u.id = mp.userId
        WHERE mp.isFinished = 1
          AND mp.mediaItemType = 'book'
          AND u.type != 'guest'
          AND u.isActive = 1${countedOnly}
        GROUP BY u.id
      `
      const listenSql = cutoff
        ? `
        SELECT u.id AS userId, u.username AS username, SUM(ps.timeListening) AS secondsListened
        FROM playbackSessions ps
        JOIN users u ON u.id = ps.userId
        WHERE ps.mediaItemType = 'book'
          AND ps.date >= ?
          AND u.type != 'guest'
          AND u.isActive = 1
        GROUP BY u.id
      `
        : `
        SELECT u.id AS userId, u.username AS username, SUM(ps.timeListening) AS secondsListened
        FROM playbackSessions ps
        JOIN users u ON u.id = ps.userId
        WHERE ps.mediaItemType = 'book'
          AND u.type != 'guest'
          AND u.isActive = 1
        GROUP BY u.id
      `

      const [finishedRes, listenRes] = await Promise.all([
        c.execute(cutoff ? { sql: finishedSql, args: [cutoff] } : finishedSql),
        c.execute(cutoff ? { sql: listenSql, args: [cutoff] } : listenSql),
      ])

      // Merge both result sets into one map keyed by userId.
      const byUser = new Map()
      const ensure = (userId, username) => {
        let e = byUser.get(userId)
        if (!e) {
          e = { userId, username: username || '', booksFinished: 0, secondsListened: 0 }
          byUser.set(userId, e)
        } else if (!e.username && username) {
          e.username = username
        }
        return e
      }

      for (const row of finishedRes.rows) {
        const e = ensure(String(row.userId), String(row.username ?? ''))
        e.booksFinished = Number(row.booksFinished) || 0
      }
      for (const row of listenRes.rows) {
        const e = ensure(String(row.userId), String(row.username ?? ''))
        e.secondsListened = Number(row.secondsListened) || 0
      }

      // Rank by time listened in the window, with books finished as the
      // tiebreak. Time is what the row's headline number shows, so ranking on
      // anything else reads as broken (a 16h user sitting below a 52m one).
      const entries = [...byUser.values()]
      entries.sort(
        (a, b) => b.secondsListened - a.secondsListened || b.booksFinished - a.booksFinished,
      )
      return entries.slice(0, LEADERBOARD_INTERNAL_CAP)
    } catch {
      return []
    }
  })
}

// How many distinct books one user has finished, optionally only those finished
// on/after `sinceDate` ('YYYY-MM-DD'). Same isFinished/book filter as the
// leaderboard, scoped to one user. The window is a lexicographic compare on
// finishedAt (never datetime()) - safe against ABS's DATE text shape, matching
// the leaderboard windowing. Returns 0 on any failure or when the db isn't
// mounted (callers degrade the field to null then). Cached by (user, since).
export async function getFinishedCountForUser(userId, sinceDate = null) {
  if (!userId) return 0
  const c = await ensureClient()
  if (!c) return 0
  return cached(`finishedForUser:${userId}:${sinceDate ?? ''}`, async () => {
    try {
      const countedOnly = await countedOnlySql('')
      const sql = sinceDate
        ? `SELECT COUNT(*) AS n FROM mediaProgresses
           WHERE userId = ? AND isFinished = 1 AND mediaItemType = 'book'
             AND finishedAt >= ?${countedOnly}`
        : `SELECT COUNT(*) AS n FROM mediaProgresses
           WHERE userId = ? AND isFinished = 1 AND mediaItemType = 'book'${countedOnly}`
      const res = await c.execute({
        sql,
        args: sinceDate ? [userId, sinceDate] : [userId],
      })
      return Number(res.rows[0]?.n) || 0
    } catch {
      return 0
    }
  })
}

// --- Stats highlights (for /hs/stats) --------------------------------------
//
// Personal "highlight" badges over a user's FINISHED books, all from a direct db
// read (needs the read-only db mounted; degrade to null on a slim install).
// Books only; the caller's own finishes. Cached per user.

// The user's longest + shortest FINISHED book by canonical length (books.duration,
// FLOAT seconds - the book's length, not the per-user progress duration). Each is
// { title, durationSec } or null (no finished book with a positive duration).
export async function getFinishedExtremesForUser(userId) {
  if (!userId) return { longest: null, shortest: null }
  const c = await ensureClient()
  if (!c) return { longest: null, shortest: null }
  return cached(`finishedExtremes:${userId}`, async () => {
    try {
      const res = await c.execute({
        sql: `SELECT b.title AS title, b.duration AS dur, li.id AS libraryItemId
                FROM mediaProgresses mp
                JOIN books b ON b.id = mp.mediaItemId
                LEFT JOIN libraryItems li ON li.mediaId = b.id
               WHERE mp.userId = ? AND mp.isFinished = 1
                 AND mp.mediaItemType = 'book' AND b.duration > 0${await countedOnlySql()}
               ORDER BY b.duration`,
        args: [userId],
      })
      const rows = res.rows
      if (!rows.length) return { longest: null, shortest: null }
      const mk = (r) => ({
        title: String(r.title ?? ''),
        durationSec: Number(r.dur) || 0,
        libraryItemId: r.libraryItemId != null ? String(r.libraryItemId) : null,
      })
      return { shortest: mk(rows[0]), longest: mk(rows[rows.length - 1]) }
    } catch {
      return { longest: null, shortest: null }
    }
  })
}

// The author the user has FINISHED the most books by, as { name, count } or null.
// Author via the bookAuthors join (matching readImportInventory's join). A book
// with multiple authors counts toward each.
export async function getTopFinishedAuthorForUser(userId) {
  if (!userId) return null
  const c = await ensureClient()
  if (!c) return null
  return cached(`topFinishedAuthor:${userId}`, async () => {
    try {
      const res = await c.execute({
        sql: `SELECT a.name AS name, COUNT(*) AS n
                FROM mediaProgresses mp
                JOIN books b ON b.id = mp.mediaItemId
                JOIN bookAuthors ba ON ba.bookId = b.id
                JOIN authors a ON a.id = ba.authorId
               WHERE mp.userId = ? AND mp.isFinished = 1 AND mp.mediaItemType = 'book'${await countedOnlySql()}
               GROUP BY a.name
               ORDER BY n DESC
               LIMIT 1`,
        args: [userId],
      })
      const row = res.rows[0]
      if (!row || !row.name) return null
      return { name: String(row.name), count: Number(row.n) || 0 }
    } catch {
      return null
    }
  })
}

// Finished-book counts per series, for series-follow suggestions:
// [{ userId, seriesId, name, finishedCount, author }]. Only series where the
// user finished at least `minFinished` distinct books. Pass a userId for one
// user, or null for every (non-guest, active) user. author is the first author
// of any finished book in the series. [] on any failure.
export async function getFinishedSeriesCounts(userId = null, minFinished = 3) {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute({
      sql: `SELECT mp.userId AS userId, s.id AS seriesId, s.name AS name,
                   COUNT(DISTINCT b.id) AS n,
                   MIN((SELECT a.name FROM authors a
                          JOIN bookAuthors ba ON ba.authorId = a.id
                         WHERE ba.bookId = b.id LIMIT 1)) AS author
              FROM mediaProgresses mp
              JOIN users u ON u.id = mp.userId
              JOIN books b ON b.id = mp.mediaItemId
              JOIN bookSeries bs ON bs.bookId = b.id
              JOIN series s ON s.id = bs.seriesId
             WHERE mp.isFinished = 1 AND mp.mediaItemType = 'book'
               AND u.type != 'guest' AND u.isActive = 1
               AND s.name IS NOT NULL AND s.name != ''
               AND (? IS NULL OR mp.userId = ?)
             GROUP BY mp.userId, s.id
            HAVING COUNT(DISTINCT b.id) >= ?`,
      args: [userId, userId, minFinished],
    })
    return res.rows.map((r) => ({
      userId: String(r.userId),
      seriesId: String(r.seriesId),
      name: String(r.name),
      finishedCount: Number(r.n) || 0,
      author: r.author == null ? undefined : String(r.author),
    }))
  } catch {
    return []
  }
}

// The narrator the user has FINISHED the most books by, as { name, count } or
// null. Narrators are a JSON string array on books.narrators (like books.genres),
// so parse-and-count in JS - same shape as getFinishedGenresForUsers. A book with
// multiple narrators counts toward each.
export async function getTopFinishedNarratorForUser(userId) {
  if (!userId) return null
  const c = await ensureClient()
  if (!c) return null
  return cached(`topFinishedNarrator:${userId}`, async () => {
    try {
      const res = await c.execute({
        sql: `SELECT b.narrators AS narrators
                FROM mediaProgresses mp
                JOIN books b ON b.id = mp.mediaItemId
               WHERE mp.userId = ? AND mp.isFinished = 1 AND mp.mediaItemType = 'book'${await countedOnlySql()}`,
        args: [userId],
      })
      const counts = new Map()
      for (const row of res.rows) {
        const raw = row.narrators
        if (raw == null) continue
        let list
        try {
          list = typeof raw === 'string' ? JSON.parse(raw) : raw
        } catch {
          continue
        }
        if (!Array.isArray(list)) continue
        for (const name of list) {
          if (typeof name !== 'string' || !name) continue
          counts.set(name, (counts.get(name) || 0) + 1)
        }
      }
      let best = null
      for (const [name, count] of counts) {
        if (!best || count > best.count) best = { name, count }
      }
      return best
    } catch {
      return null
    }
  })
}

// A user's year in review over their FINISHED books: how many, how long, the
// longest and shortest, the author and narrator they spent the most books on,
// and their series activity. One pass over the year's finishes, assembled in
// JS - narrators are JSON so they can't be grouped in SQL anyway, and the row
// count here is a single year of one user's reading.
//
// `years` comes back newest-first so a caller can render the most recent first.
// Identity-neutral: the ROUTE gates this behind shareReadBooks, exactly like
// getUserFinishedBooks.
//
// Note ABS overwrites finishedAt on a re-finish and keeps no completion history
// (see the comment on getDailyFinished), so a re-read counts only toward the
// year of its most recent finish.
export async function getYearsInReviewForUser(userId, allowedMediaIds = null) {
  if (!userId) return []
  const c = await ensureClient()
  if (!c) return []
  // Filtered results are per viewer, so they are not cached under the shared key.
  const run = async () => {
    try {
      const res = await c.execute({
        sql: `
          SELECT mp.finishedAt AS finishedAt, b.id AS bookId, b.title AS title,
                 b.duration AS dur, b.narrators AS narrators,
                 (SELECT a.name FROM authors a
                    JOIN bookAuthors ba ON ba.authorId = a.id
                   WHERE ba.bookId = b.id LIMIT 1) AS author,
                 (SELECT s.name FROM series s
                    JOIN bookSeries bs ON bs.seriesId = s.id
                   WHERE bs.bookId = b.id LIMIT 1) AS series
          FROM mediaProgresses mp
          JOIN books b ON b.id = mp.mediaItemId
          WHERE mp.userId = ? AND mp.isFinished = 1 AND mp.mediaItemType = 'book'
            AND mp.finishedAt IS NOT NULL${await countedOnlySql()}
        `,
        args: [userId],
      })

      // Bucket by the year prefix of the stored text. Lexicographic, never
      // datetime() - finishedAt is Sequelize DATE-as-text in one of two shapes
      // and both start with YYYY (see the note on getUserCompareStats).
      const byYear = new Map()
      for (const row of res.rows) {
        if (allowedMediaIds && !allowedMediaIds.has(String(row.bookId))) continue
        const raw = row.finishedAt == null ? '' : String(row.finishedAt)
        const year = raw.slice(0, 4)
        if (!/^\d{4}$/.test(year)) continue
        let y = byYear.get(year)
        if (!y) {
          y = {
            books: 0,
            seconds: 0,
            longest: null,
            shortest: null,
            authors: new Map(),
            narrators: new Map(),
            series: new Map(),
          }
          byYear.set(year, y)
        }
        y.books += 1

        const dur = Number(row.dur) || 0
        const title = row.title == null ? '' : String(row.title)
        if (dur > 0) {
          y.seconds += dur
          const entry = { title, durationSec: dur }
          if (!y.longest || dur > y.longest.durationSec) y.longest = entry
          if (!y.shortest || dur < y.shortest.durationSec) y.shortest = entry
        }

        const author = row.author == null ? '' : String(row.author)
        if (author) y.authors.set(author, (y.authors.get(author) || 0) + 1)

        // books.narrators is a JSON string array; a book with several narrators
        // counts toward each, matching getTopFinishedNarratorForUser.
        if (row.narrators != null) {
          try {
            const list =
              typeof row.narrators === 'string' ? JSON.parse(row.narrators) : row.narrators
            if (Array.isArray(list)) {
              for (const name of list) {
                if (typeof name === 'string' && name) {
                  y.narrators.set(name, (y.narrators.get(name) || 0) + 1)
                }
              }
            }
          } catch {
            // A malformed narrators blob shouldn't drop the whole year.
          }
        }

        const series = row.series == null ? '' : String(row.series)
        if (series) {
          const s = y.series.get(series) || { books: 0, seconds: 0 }
          s.books += 1
          s.seconds += dur
          y.series.set(series, s)
        }
      }

      // Which series a year STARTED: first seen in that year, reading forward
      // from the oldest, so a series carried over from an earlier year doesn't
      // count again.
      const seenSeries = new Set()
      const startedByYear = new Map()
      for (const year of [...byYear.keys()].sort()) {
        let started = 0
        for (const name of byYear.get(year).series.keys()) {
          if (!seenSeries.has(name)) {
            seenSeries.add(name)
            started += 1
          }
        }
        startedByYear.set(year, started)
      }

      const topOf = (map, key) => {
        let best = null
        for (const [name, v] of map) {
          const count = key ? v[key] : v
          if (!best || count > best.count) best = { name, count }
        }
        return best
      }

      return [...byYear.entries()]
        .sort((a, b) => (a[0] < b[0] ? 1 : -1))
        .map(([year, y]) => {
          let topBooks = null
          let topTime = null
          for (const [name, v] of y.series) {
            if (!topBooks || v.books > topBooks.count) topBooks = { name, count: v.books }
            if (!topTime || v.seconds > topTime.seconds) {
              topTime = { name, seconds: Math.round(v.seconds) }
            }
          }
          return {
            year: Number(year),
            books: y.books,
            seconds: Math.round(y.seconds),
            longest: y.longest,
            shortest: y.shortest,
            topAuthor: topOf(y.authors),
            topNarrator: topOf(y.narrators),
            topSeriesByBooks: topBooks,
            topSeriesByTime: topTime,
            seriesStarted: startedByYear.get(year) || 0,
          }
        })
    } catch {
      return []
    }
  }
  return allowedMediaIds ? run() : cached(`yearsInReview:${userId}`, run)
}

// Resolve a book by its media id (books.id, = mediaProgresses.mediaItemId) to its
// title + canonical length + owning library-item id + first author, for the
// "most re-read" highlight badge and the finished-book rating prompt (bookCompletionsStore stores only the media id). libraryItemId
// lets the client render a cover; it's the newest libraryItems row that points at
// this book (a book is normally owned once). Returns null when the db isn't
// mounted or the book no longer exists in the library. Cached per media id.
export async function getBookByMediaId(mediaItemId) {
  if (!mediaItemId) return null
  const c = await ensureClient()
  if (!c) return null
  return cached(`bookByMediaId:${mediaItemId}`, async () => {
    try {
      const res = await c.execute({
        sql: `SELECT b.title AS title, b.duration AS dur,
                     (SELECT li.id FROM libraryItems li
                       WHERE li.mediaId = b.id AND li.mediaType = 'book'
                       LIMIT 1) AS libraryItemId,
                     (SELECT a.name FROM authors a
                        JOIN bookAuthors ba ON ba.authorId = a.id
                       WHERE ba.bookId = b.id LIMIT 1) AS author
                FROM books b
               WHERE b.id = ?
               LIMIT 1`,
        args: [String(mediaItemId)],
      })
      const row = res.rows[0]
      if (!row) return null
      return {
        title: String(row.title ?? ''),
        durationSec: Number(row.dur) || 0,
        libraryItemId: row.libraryItemId == null ? null : String(row.libraryItemId),
        author: row.author == null ? null : String(row.author),
      }
    } catch {
      return null
    }
  })
}

// Resolve MANY media ids to their book row in one query, keyed by media id.
//
// The single-id getBookByMediaId above is fine for a highlight badge, but a
// paginated finished-books list would call it once per row - an N+1 against the
// ABS db for every page. Same media-id -> libraryItems hop, plus the author name
// a list row needs. Ids not present in the library are simply absent from the
// result, so callers can tell "left the library" from "never finished".
// Returns {} on any failure or when the db isn't mounted.
export async function getBooksByMediaIdsBulk(mediaItemIds = []) {
  const ids = [...new Set(mediaItemIds.filter(Boolean))].map(String)
  if (!ids.length) return {}
  const c = await ensureClient()
  if (!c) return {}
  try {
    const placeholders = ids.map(() => '?').join(', ')
    const res = await c.execute({
      sql: `
        SELECT b.id AS mediaId, b.title AS title, b.duration AS dur,
               (SELECT li.id FROM libraryItems li
                 WHERE li.mediaId = b.id AND li.mediaType = 'book'
                 LIMIT 1) AS libraryItemId,
               (SELECT a.name FROM authors a
                  JOIN bookAuthors ba ON ba.authorId = a.id
                 WHERE ba.bookId = b.id LIMIT 1) AS authorName
          FROM books b
         WHERE b.id IN (${placeholders})
      `,
      args: ids,
    })
    const out = {}
    for (const row of res.rows) {
      out[String(row.mediaId)] = {
        title: String(row.title ?? ''),
        author: row.authorName == null ? '' : String(row.authorName),
        durationSec: Number(row.dur) || 0,
        libraryItemId: row.libraryItemId == null ? null : String(row.libraryItemId),
      }
    }
    return out
  } catch {
    return {}
  }
}

// --- Daily listening aggregates (for the stats-snapshot job) ---------------
//
// Per (user, day) listening totals for the snapshot job, over the recent window
// only (playbackSessions has no index; a full-table scan is bounded by reading
// just the last N days). date is ABS's own 'YYYY-MM-DD' day bucket, so the
// windowing is a lexicographic >= compare (never datetime()), matching the
// leaderboard. Books only; guests/inactive excluded to match every other
// cross-user read. Returns [] on any failure or when the db isn't mounted.
export async function getDailyListening(sinceDate) {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute({
      sql: `
        SELECT ps.userId AS userId, ps.date AS date,
               SUM(ps.timeListening) AS seconds, COUNT(*) AS sessions
        FROM playbackSessions ps
        JOIN users u ON u.id = ps.userId
        WHERE ps.mediaItemType = 'book'
          AND ps.date >= ?
          AND u.type != 'guest'
          AND u.isActive = 1
        GROUP BY ps.userId, ps.date
      `,
      args: [String(sinceDate)],
    })
    return res.rows.map((r) => ({
      userId: String(r.userId),
      date: String(r.date),
      seconds: Number(r.seconds) || 0,
      sessions: Number(r.sessions) || 0,
    }))
  } catch {
    return []
  }
}

// --- Server-wide listening activity (for Admin > Server Stats) ------------
//
// All-time listening seconds grouped into the caller's current local hour and
// weekday. This is deliberately anonymous: the admin surface needs the server's
// overall shape, not per-user rows. Both books and podcasts count because this
// is server activity rather than the book-only social/leaderboard metric.
//
// `tzOffsetMinutes` follows Date.getTimezoneOffset(): positive values are west
// of UTC, so local time = UTC - offset. SQLite applies that as one modifier and
// performs the aggregation without sending the full session table to Node.
export async function getServerListeningActivity(tzOffsetMinutes = 0) {
  const c = await ensureClient()
  if (!c) return null

  const parsed = Number(tzOffsetMinutes)
  const offset = Number.isFinite(parsed) ? Math.max(-840, Math.min(840, Math.trunc(parsed))) : 0
  const modifier = `${offset > 0 ? '-' : '+'}${Math.abs(offset)} minutes`

  try {
    const res = await c.execute({
      sql: `
        SELECT
          CAST(strftime('%H', ps.createdAt, ?) AS INTEGER) AS hour,
          CAST(strftime('%w', ps.createdAt, ?) AS INTEGER) AS weekday,
          SUM(ps.timeListening) AS seconds
        FROM playbackSessions ps
        JOIN users u ON u.id = ps.userId
        WHERE ps.createdAt IS NOT NULL
          AND ps.timeListening > 0
          AND u.type != 'guest'
        GROUP BY hour, weekday
      `,
      args: [modifier, modifier],
    })

    const byHour = Array(24).fill(0)
    const byDay = Array(7).fill(0)
    for (const row of res.rows) {
      if (row.hour == null || row.weekday == null) continue
      const hour = Number(row.hour)
      const weekday = Number(row.weekday)
      const seconds = Number(row.seconds) || 0
      if (Number.isInteger(hour) && hour >= 0 && hour < 24) byHour[hour] += seconds
      if (Number.isInteger(weekday) && weekday >= 0 && weekday < 7) byDay[weekday] += seconds
    }

    return { byHour, byDay }
  } catch (err) {
    appLog.error('absdb', `server listening activity failed: ${err?.message ?? err}`)
    return null
  }
}

// Per (user, day) count of distinct books FINISHED on that day, over the recent
// window. finishedAt is a DATE text; we bucket by its leading 'YYYY-MM-DD' via
// substr (not datetime()) so the day key lines up with playbackSessions.date,
// and window with a lexicographic >= on the same prefix. Books only;
// guests/inactive excluded. Returns [] on any failure / when unmounted.
export async function getDailyFinished(sinceDate) {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute({
      sql: `
        SELECT mp.userId AS userId,
               substr(mp.finishedAt, 1, 10) AS date,
               COUNT(*) AS finished
        FROM mediaProgresses mp
        JOIN users u ON u.id = mp.userId
        WHERE mp.isFinished = 1
          AND mp.mediaItemType = 'book'
          AND mp.finishedAt IS NOT NULL
          AND substr(mp.finishedAt, 1, 10) >= ?
          AND u.type != 'guest'
          AND u.isActive = 1${await countedOnlySql()}
        GROUP BY mp.userId, substr(mp.finishedAt, 1, 10)
      `,
      args: [String(sinceDate)],
    })
    return res.rows.map((r) => ({
      userId: String(r.userId),
      date: String(r.date),
      finished: Number(r.finished) || 0,
    }))
  } catch {
    return []
  }
}

// Current per-(user, book) finish state for every finished book on the server,
// for the completion-tracking snapshot (jobs/statsSnapshot.js -> book_completions).
// ABS overwrites mediaProgresses.finishedAt on a re-finish and keeps no completion
// count, so re-reads aren't derivable from a single read - the snapshot compares
// THIS current state against the durable state HS stored last night to detect a
// new completion (a book that flipped unfinished->finished, or whose finishedAt
// moved forward while finished). We therefore need the FULL finished set, not a
// recent window: any book, finished long ago, can be re-finished today.
//
// finishedAt is returned as a ms epoch (Date.parse of ABS's DATE text), null when
// unparseable - the job compares epochs, never the raw text. Books only;
// guests/inactive excluded to match every other cross-user read. [] on any
// failure / when the db isn't mounted. Not cached: the nightly job is the only
// caller and wants a fresh read.
export async function getFinishStates() {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute(`
      SELECT mp.userId AS userId, mp.mediaItemId AS mediaItemId,
             mp.finishedAt AS finishedAt
      FROM mediaProgresses mp
      JOIN users u ON u.id = mp.userId
      WHERE mp.isFinished = 1
        AND mp.mediaItemType = 'book'
        AND u.type != 'guest'
        AND u.isActive = 1
    `)
    return res.rows.map((r) => {
      const raw = r.finishedAt
      const ms = raw != null ? Date.parse(String(raw)) : NaN
      return {
        userId: String(r.userId),
        mediaItemId: String(r.mediaItemId),
        finishedAt: Number.isNaN(ms) ? null : ms,
      }
    })
  } catch {
    return []
  }
}

// --- Compare (for /hs/social/compare) --------------------------------------
//
// One user's comparable totals: books finished (all-time), seconds listened
// (all-time), distinct active days (distinct playbackSessions.date), average
// seconds per active day, and books finished this year (when `yearStart`, a
// 'YYYY-01-01' cutoff, is given). Books only; the caller passes their own or an
// opted-in user's id (the route gates which users are askable via the leaderboard
// privacy roster - this reader is identity-neutral). null when the db isn't
// mounted. Cached per (user, yearStart).
export async function getUserCompareStats(userId, yearStart = null) {
  if (!userId) return null
  const c = await ensureClient()
  if (!c) return null
  return cached(`compareUser:${userId}:${yearStart ?? ''}`, async () => {
    try {
      const countedOnly = await countedOnlySql('')
      const [finishedRes, listenRes, yearRes] = await Promise.all([
        c.execute({
          sql: `SELECT COUNT(*) AS n FROM mediaProgresses
                WHERE userId = ? AND isFinished = 1 AND mediaItemType = 'book'${countedOnly}`,
          args: [userId],
        }),
        c.execute({
          sql: `SELECT SUM(timeListening) AS secs, COUNT(DISTINCT date) AS days
                FROM playbackSessions
                WHERE userId = ? AND mediaItemType = 'book'`,
          args: [userId],
        }),
        // Books finished since Jan 1 of the caller's local year (lexicographic
        // compare on finishedAt, matching getFinishedCountForUser's windowing).
        yearStart
          ? c.execute({
              sql: `SELECT COUNT(*) AS n FROM mediaProgresses
                    WHERE userId = ? AND isFinished = 1 AND mediaItemType = 'book'
                      AND finishedAt >= ?${countedOnly}`,
              args: [userId, yearStart],
            })
          : Promise.resolve({ rows: [{ n: null }] }),
      ])
      const secs = Number(listenRes.rows[0]?.secs) || 0
      const days = Number(listenRes.rows[0]?.days) || 0
      const yearN = yearRes.rows[0]?.n
      return {
        booksFinished: Number(finishedRes.rows[0]?.n) || 0,
        secondsListened: secs,
        activeDays: days,
        avgPerActiveDaySec: days ? secs / days : 0,
        booksThisYear: yearN == null ? null : Number(yearN) || 0,
      }
    } catch {
      return null
    }
  })
}

// --- Viewer access (library + tag + explicit permissions) -------------------
//
// ABS hides items from a user by library (librariesAccessible), by tag
// (itemTagsSelected, as an allow- or deny-list) and by the explicit flag. Social
// features read other users' progress straight from the database, which knows
// nothing of the VIEWER, so every list of items shown to someone must be
// filtered through this first. Mirrors User.checkCanAccessLibraryItem in ABS.
//
// Returns null when the viewer can see everything (no filtering needed), else
// { itemIds, mediaIds } Sets of the book items they may see. A viewer we cannot
// read (unknown user, bad JSON, db error) sees nothing.
function parseJsonArray(v) {
  if (Array.isArray(v)) return v
  if (typeof v !== 'string' || !v) return []
  try {
    const out = JSON.parse(v)
    return Array.isArray(out) ? out : []
  } catch {
    return []
  }
}

export async function getViewerAccess(viewerUserId) {
  const empty = { itemIds: new Set(), mediaIds: new Set() }
  if (!viewerUserId) return empty
  const c = await ensureClient()
  if (!c) return empty
  return cached(`viewerAccess:${viewerUserId}`, async () => {
    try {
      const u = await c.execute({
        sql: `SELECT type, isActive, permissions FROM users WHERE id = ?`,
        args: [viewerUserId],
      })
      const row = u.rows[0]
      if (!row || row.isActive === 0) return empty
      let perms = {}
      try {
        perms = JSON.parse(String(row.permissions ?? '{}')) || {}
      } catch {
        return empty
      }
      const allLibraries = !!perms.accessAllLibraries
      const allTags = !!perms.accessAllTags
      const explicitOk = !!perms.accessExplicitContent
      if (allLibraries && allTags && explicitOk) return null

      const libraries = new Set(parseJsonArray(perms.librariesAccessible).map(String))
      const tagsSelected = parseJsonArray(perms.itemTagsSelected).map(String)
      const tagsDenylist = !!perms.selectedTagsNotAccessible
      const res = await c.execute(
        `SELECT li.id AS itemId, li.mediaId AS mediaId, li.libraryId AS libraryId,
                b.explicit AS explicit, b.tags AS tags
           FROM libraryItems li
           JOIN books b ON b.id = li.mediaId
          WHERE li.mediaType = 'book'`,
      )
      const itemIds = new Set()
      const mediaIds = new Set()
      for (const r of res.rows) {
        if (!allLibraries && !libraries.has(String(r.libraryId))) continue
        if (Number(r.explicit) && !explicitOk) continue
        if (!allTags) {
          const tags = parseJsonArray(r.tags).map(String)
          const ok = tagsDenylist
            ? tags.every((t) => !tagsSelected.includes(t))
            : tags.some((t) => tagsSelected.includes(t))
          if (!ok) continue
        }
        itemIds.add(String(r.itemId))
        mediaIds.add(String(r.mediaId))
      }
      return { itemIds, mediaIds }
    } catch (err) {
      appLog.error('absdb', `viewerAccess failed for ${viewerUserId}: ${err?.message ?? err}`)
      return empty
    }
  })
}

/** True when `access` (from getViewerAccess) lets the viewer see this item. */
export function canSeeItem(access, libraryItemId) {
  return access === null || access.itemIds.has(String(libraryItemId))
}

// --- Profile (for /hs/social/profile) ---------------------------------------
//
// One user's most recent book session, resolved to a real library item so the
// profile can render it as a hero. Derived from playbackSessions.updatedAt (the
// same server-sync-driven column getActiveListeners trusts - never
// mediaProgresses.updatedAt, which a client can set arbitrarily). `isLive` is
// true when that session updated within cutoffMs, so one query answers both
// "listening right now" and "last listened to". The item is resolved the same
// two ways as getActiveListeners: extraData.libraryItemId, falling back to the
// libraryItems.mediaId hop for older rows. Progress comes from mediaProgresses
// for that item, so the hero can show how far along they are.
//
// Identity-neutral: the ROUTE decides whether the caller may see this (the
// shareCurrentlyListening gate). null when the db isn't mounted, the user has no
// book session, or the date-format probe fails.
export async function getUserCurrentListen(userId, cutoffMs = 3 * 60 * 1000) {
  if (!userId) return null
  const c = await ensureClient()
  if (!c) return null
  const bucket = Math.floor(Date.now() / CACHE_TTL_MS)
  return cached(`currentListen:${bucket}:${userId}:${cutoffMs}`, async () => {
    // NOTE: the date-format probe is deliberately NOT a gate here. It's only
    // needed to decide isLive; failing it must still return the last listen
    // (with isLive false), or a box whose updatedAt text we can't parse would
    // show every profile as "Nothing playing" forever - and the probe result is
    // cached process-wide, so one odd sample would poison every user.
    const fmt = await probeListenFormat(c)
    try {
      // Resolving a session to a library item, robustly. Two traps here, both
      // of which silently emptied this query before:
      //
      // 1. json_extract() raises "malformed JSON" and aborts the WHOLE query if
      //    ANY scanned row has non-JSON extraData (an empty string is enough).
      //    A `json_valid(e) AND json_extract(e, ...)` guard does NOT save you:
      //    SQLite doesn't promise to short-circuit AND/OR, and in practice it
      //    still evaluates the extract. CASE WHEN *does* guarantee order, so
      //    every json_extract here is wrapped in one.
      // 2. json_valid(NULL) is NULL, not 0 - so `NOT json_valid(e)` is NULL for
      //    a NULL extraData, and a NULL predicate is not true, which dropped
      //    every legacy row. Compare with `IS NOT 1` instead of NOT.
      //
      // One coalesced expression resolves the item both ways, so a row is never
      // matched by neither branch: prefer extraData.libraryItemId when it's
      // safely readable, else hop through libraryItems.mediaId.
      const res = await c.execute({
        sql: `
          SELECT libraryItemId, updatedAt FROM (
            SELECT
              COALESCE(
                CASE WHEN json_valid(ps.extraData) = 1
                     THEN json_extract(ps.extraData, '$.libraryItemId')
                END,
                li.id
              ) AS libraryItemId,
              ps.updatedAt AS updatedAt
            FROM playbackSessions ps
            LEFT JOIN libraryItems li
              ON li.mediaId = ps.mediaItemId AND li.mediaType = 'book'
            WHERE ps.userId = ? AND ps.mediaItemType = 'book'
          )
          WHERE libraryItemId IS NOT NULL
          ORDER BY updatedAt DESC
          LIMIT 1
        `,
        args: [userId],
      })
      const row = res.rows[0]
      if (!row) {
        // Not an error - the user may genuinely have no book sessions. Logged
        // because "Nothing playing" for someone with recorded hours is the
        // symptom we keep chasing, and this says which layer came up empty.
        appLog.info('absdb', `currentListen: no resolvable book session for user ${userId}`)
        return null
      }
      const libraryItemId = row.libraryItemId == null ? '' : String(row.libraryItemId)
      if (!libraryItemId) {
        appLog.warn(
          'absdb',
          `currentListen: session resolved to an empty item id for user ${userId}`,
        )
        return null
      }

      // Title/author/progress for the hero. A missing item (deleted since the
      // session) still returns the session shell; the UI falls back to a
      // typeset cover.
      const meta = await c.execute({
        sql: `
          SELECT b.title AS title, b.narrators AS narrators,
                 b.duration AS bookDuration,
                 mp.currentTime AS currentTime, mp.duration AS progressDuration,
                 mp.isFinished AS isFinished
          FROM libraryItems li
          JOIN books b ON b.id = li.mediaId
          LEFT JOIN mediaProgresses mp
            ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book' AND mp.userId = ?
          WHERE li.id = ? AND li.mediaType = 'book'
          LIMIT 1
        `,
        args: [userId, libraryItemId],
      })
      const m = meta.rows[0] || {}
      const updatedMs = row.updatedAt != null ? Date.parse(String(row.updatedAt)) : NaN
      // Prefer a real parsed timestamp for the liveness check; fall back to the
      // lexicographic compare (in the column's own textual shape) only when the
      // text didn't parse. If neither works, isLive is simply false - we still
      // show the book as their last listen.
      let isLive = false
      if (!Number.isNaN(updatedMs)) {
        isLive = Date.now() - updatedMs <= cutoffMs
      } else if (fmt && row.updatedAt != null) {
        isLive = String(row.updatedAt) >= fmt(new Date(Date.now() - cutoffMs))
      }
      // mediaProgresses has NO `progress` column - ABS stores currentTime and a
      // per-user duration and derives the fraction. Prefer the progress row's
      // own duration (what ABS measured this user against); fall back to the
      // book's when the row is missing (never listened, or progress not synced).
      const currentTimeSec = Number(m.currentTime) || 0
      const durationSec = Number(m.progressDuration) || Number(m.bookDuration) || 0
      const isFinished = Number(m.isFinished) === 1
      const progress = isFinished
        ? 1
        : durationSec > 0
          ? Math.min(Math.max(currentTimeSec / durationSec, 0), 1)
          : 0
      return {
        libraryItemId,
        title: m.title == null ? '' : String(m.title),
        author: await getItemAuthorName(c, libraryItemId),
        narrator: parseFirstJsonName(m.narrators),
        durationSec,
        currentTimeSec,
        progress,
        isFinished,
        lastListenedAt: Number.isNaN(updatedMs) ? null : updatedMs,
        isLive,
      }
    } catch (err) {
      // NEVER swallow this silently. A bare `catch { return null }` here made
      // the profile hero read "Nothing playing" for a user with hundreds of
      // recorded hours, and hid the real SQL error through several rounds of
      // fixes. The feature still degrades (returns null) - but it says why.
      appLog.error('absdb', `currentListen failed for user ${userId}: ${err?.message ?? err}`)
      return null
    }
  })
}

// ABS stores books.narrators as a JSON array of plain strings. Return the first
// name, or '' when absent/unparseable.
function parseFirstJsonName(raw) {
  if (raw == null) return ''
  try {
    const arr = JSON.parse(String(raw))
    return Array.isArray(arr) && arr.length ? String(arr[0] ?? '') : ''
  } catch {
    return ''
  }
}

// Primary author name for a library item, via ABS's bookAuthors join table.
// '' when the item has no author row.
async function getItemAuthorName(c, libraryItemId) {
  try {
    const res = await c.execute({
      sql: `
        SELECT a.name AS name
        FROM libraryItems li
        JOIN bookAuthors ba ON ba.bookId = li.mediaId
        JOIN authors a ON a.id = ba.authorId
        WHERE li.id = ?
        LIMIT 1
      `,
      args: [libraryItemId],
    })
    return res.rows[0]?.name == null ? '' : String(res.rows[0].name)
  } catch {
    return ''
  }
}

// Every finish ABS holds for one user, for the finished-books list
// (lib/finishedLog.js): the same rows getFinishedCountForUser counts, before
// the ones they set aside are taken out. A book that has left the library keeps
// its progress row and still counts, so it is listed with no libraryItemId.
// Not cached: it is read back right after a correction.
export async function getFinishedRowsForUser(userId) {
  if (!userId) return []
  const c = await ensureClient()
  if (!c) return []
  const res = await c.execute({
    sql: `
      SELECT mp.id AS progressId, mp.mediaItemId AS mediaItemId, mp.finishedAt AS finishedAt,
             b.title AS title, COALESCE(b.duration, mp.duration) AS dur,
             (SELECT li.id FROM libraryItems li
               WHERE li.mediaId = mp.mediaItemId AND li.mediaType = 'book' LIMIT 1) AS libraryItemId,
             (SELECT a.name FROM authors a
                JOIN bookAuthors ba ON ba.authorId = a.id
               WHERE ba.bookId = mp.mediaItemId LIMIT 1) AS author,
             (SELECT bs.sequence FROM bookSeries bs
               WHERE bs.bookId = mp.mediaItemId LIMIT 1) AS sequence
        FROM mediaProgresses mp
        LEFT JOIN books b ON b.id = mp.mediaItemId
       WHERE mp.userId = ? AND mp.isFinished = 1 AND mp.mediaItemType = 'book'`,
    args: [userId],
  })
  return res.rows.map((r) => {
    const raw = r.finishedAt == null ? '' : String(r.finishedAt)
    const ms = Date.parse(raw)
    return {
      mediaItemId: String(r.mediaItemId),
      progressId: String(r.progressId),
      libraryItemId: r.libraryItemId == null ? '' : String(r.libraryItemId),
      title: r.title ? String(r.title) : 'A book no longer in your library',
      author: r.author == null ? '' : String(r.author),
      durationSec: Number(r.dur) || 0,
      sequence: r.sequence == null || r.sequence === '' ? null : String(r.sequence),
      lastFinishedAt: Number.isNaN(ms) ? null : ms,
      // Read off the stored text, like the "this year" count, so the two agree.
      year: /^\d{4}/.test(raw) ? Number(raw.slice(0, 4)) : null,
    }
  })
}

// How many counted finishes a user has on one 'YYYY-MM-DD' day.
export async function getFinishedCountOnDay(userId, day) {
  const c = await ensureClient()
  if (!c) return 0
  const res = await c.execute({
    sql: `SELECT COUNT(*) AS n FROM mediaProgresses
           WHERE userId = ? AND isFinished = 1 AND mediaItemType = 'book'
             AND substr(finishedAt, 1, 10) = ?${await countedOnlySql('')}`,
    args: [userId, day],
  })
  return Number(res.rows[0]?.n) || 0
}

// Every book a user has finished, newest finish first, resolved to library
// items so the profile can render covers and link through. Identity-neutral -
// the ROUTE gates this behind shareReadBooks. Capped so a heavy reader can't
// produce an unbounded response. [] on any failure or when the db isn't mounted.
const PROFILE_FINISHED_CAP = 500
export async function getUserFinishedBooks(userId, limit = PROFILE_FINISHED_CAP) {
  if (!userId) return []
  const c = await ensureClient()
  if (!c) return []
  const cap = Math.min(Math.max(Number(limit) || PROFILE_FINISHED_CAP, 1), PROFILE_FINISHED_CAP)
  return cached(`profileFinished:${userId}:${cap}`, async () => {
    try {
      const res = await c.execute({
        sql: `
          SELECT li.id AS libraryItemId, b.title AS title, mp.finishedAt AS finishedAt
          FROM mediaProgresses mp
          JOIN libraryItems li
            ON li.mediaId = mp.mediaItemId AND li.mediaType = 'book'
          JOIN books b ON b.id = li.mediaId
          WHERE mp.userId = ? AND mp.isFinished = 1 AND mp.mediaItemType = 'book'${await countedOnlySql()}
          ORDER BY mp.finishedAt DESC
          LIMIT ?
        `,
        args: [userId, cap],
      })
      return res.rows.map((row) => {
        const ms = row.finishedAt != null ? Date.parse(String(row.finishedAt)) : NaN
        return {
          libraryItemId: String(row.libraryItemId),
          title: row.title == null ? '' : String(row.title),
          finishedAt: Number.isNaN(ms) ? null : ms,
        }
      })
    } catch (err) {
      appLog.error('absdb', `finishedBooks failed for user ${userId}: ${err?.message ?? err}`)
      return []
    }
  })
}

// Server-wide per-user AVERAGES over eligible (non-guest, active) users: mean
// books finished, seconds listened, avg-per-active-day, and (with `yearStart`)
// books finished this year. No identity is leaked, so this is available whenever
// the db is mounted. Averages are over the count of users who have ANY book
// session or finish (the listening population), so a library full of
// never-listened accounts doesn't drag the mean to zero. activeDays is null for
// the aggregate (a per-user notion). Cached per yearStart.
export async function getServerAggregateStats(yearStart = null) {
  const c = await ensureClient()
  if (!c) return null
  return cached(`compareServerAgg:${yearStart ?? ''}`, async () => {
    try {
      const countedOnly = await countedOnlySql()
      const [finishedRes, listenRes, yearRes] = await Promise.all([
        // Per-user finished counts, eligible users only.
        c.execute(`
          SELECT mp.userId AS userId, COUNT(*) AS n
          FROM mediaProgresses mp
          JOIN users u ON u.id = mp.userId
          WHERE mp.isFinished = 1 AND mp.mediaItemType = 'book'
            AND u.type != 'guest' AND u.isActive = 1${countedOnly}
          GROUP BY mp.userId
        `),
        // Per-user seconds + active days.
        c.execute(`
          SELECT ps.userId AS userId, SUM(ps.timeListening) AS secs,
                 COUNT(DISTINCT ps.date) AS days
          FROM playbackSessions ps
          JOIN users u ON u.id = ps.userId
          WHERE ps.mediaItemType = 'book'
            AND u.type != 'guest' AND u.isActive = 1
          GROUP BY ps.userId
        `),
        // Per-user finishes this year, when a year cutoff is given.
        yearStart
          ? c.execute({
              sql: `SELECT mp.userId AS userId, COUNT(*) AS n
                FROM mediaProgresses mp
                JOIN users u ON u.id = mp.userId
                WHERE mp.isFinished = 1 AND mp.mediaItemType = 'book'
                  AND mp.finishedAt >= ?
                  AND u.type != 'guest' AND u.isActive = 1${countedOnly}
                GROUP BY mp.userId`,
              args: [yearStart],
            })
          : Promise.resolve({ rows: [] }),
      ])
      // Union the two populations so a user with listen time but no finish (or
      // vice versa) still counts once toward the mean denominator.
      const finishedByUser = new Map()
      for (const r of finishedRes.rows) finishedByUser.set(String(r.userId), Number(r.n) || 0)
      const secsByUser = new Map()
      const daysByUser = new Map()
      for (const r of listenRes.rows) {
        secsByUser.set(String(r.userId), Number(r.secs) || 0)
        daysByUser.set(String(r.userId), Number(r.days) || 0)
      }
      const yearByUser = new Map()
      for (const r of yearRes.rows) yearByUser.set(String(r.userId), Number(r.n) || 0)
      const users = new Set([...finishedByUser.keys(), ...secsByUser.keys()])
      const n = users.size
      if (!n) {
        return {
          booksFinished: 0,
          secondsListened: 0,
          activeDays: null,
          avgPerActiveDaySec: 0,
          booksThisYear: yearStart ? 0 : null,
        }
      }
      let totalFinished = 0
      let totalSecs = 0
      let totalAvgPerDay = 0
      let totalYear = 0
      for (const u of users) {
        const secs = secsByUser.get(u) || 0
        const days = daysByUser.get(u) || 0
        totalFinished += finishedByUser.get(u) || 0
        totalSecs += secs
        totalAvgPerDay += days ? secs / days : 0
        totalYear += yearByUser.get(u) || 0
      }
      return {
        booksFinished: totalFinished / n,
        secondsListened: totalSecs / n,
        activeDays: null,
        avgPerActiveDaySec: totalAvgPerDay / n,
        booksThisYear: yearStart ? totalYear / n : null,
      }
    } catch {
      return null
    }
  })
}

// One user's email, read read-only from ABS (the source of truth for accounts).
// Used to derive a Gravatar fallback for the avatar route. Returns null when the
// db is unavailable, the user is unknown, or they have no email on file.
export async function getUserEmail(userId) {
  if (!userId) return null
  const c = await ensureClient()
  if (!c) return null
  try {
    const res = await c.execute({
      sql: `SELECT email FROM users WHERE id = ? LIMIT 1`,
      args: [userId],
    })
    const email = res.rows[0]?.email
    return email ? String(email) : null
  } catch {
    return null
  }
}

// Active ABS users available to server-local features such as Book Club
// invitations. Email stays server-side for delivery; clients receive only id +
// username. Returns [] when the ABS db mount is unavailable.
export async function listServerUsers() {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute(
      `SELECT id, username, email, type, isActive
         FROM users
        WHERE isActive IS NULL OR isActive != 0
        ORDER BY username COLLATE NOCASE ASC`,
    )
    return res.rows.map((row) => ({
      userId: String(row.id),
      username: String(row.username ?? ''),
      email: row.email ? String(row.email) : null,
      type: String(row.type ?? 'user'),
    }))
  } catch {
    return []
  }
}

// Total number of book library items across the whole server. Read straight from
// ABS's libraryItems table (the same read-only connection the social features
// use). Returns 0 when the ABS db isn't mounted (e.g. a slim install without the
// config volume) or on any error - callers treat 0 as "unknown/none".
export async function getLibraryBookCount() {
  const c = await ensureClient()
  if (!c) return 0
  try {
    const res = await c.execute(`SELECT COUNT(*) AS n FROM libraryItems WHERE mediaType = 'book'`)
    return Number(res.rows[0]?.n) || 0
  } catch {
    return 0
  }
}

// How many distinct users have finished a given library item. The progress rows
// reference the book by its media id (books.id), not the library-item id, so we
// hop libraryItems -> books to resolve it. Returns 0 on any failure.
export async function getFinishedCount(libraryItemId) {
  if (!libraryItemId) return 0
  const c = await ensureClient()
  if (!c) return 0
  try {
    const res = await c.execute({
      sql: `
        SELECT COUNT(DISTINCT mp.userId) AS n
        FROM libraryItems li
        JOIN mediaProgresses mp
          ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
        WHERE li.id = ? AND li.mediaType = 'book' AND mp.isFinished = 1
      `,
      args: [libraryItemId],
    })
    return Number(res.rows[0]?.n) || 0
  } catch {
    return 0
  }
}

// Bulk variant for shelves: { libraryItemId: finishedCount } for the ids asked
// for. Ids with no finishers are omitted (callers default missing to 0). One
// grouped query over the whole set. Returns {} on any failure.
export async function getFinishedCountsBulk(libraryItemIds = []) {
  const ids = [...new Set(libraryItemIds.filter(Boolean))]
  if (!ids.length) return {}
  const c = await ensureClient()
  if (!c) return {}
  try {
    const placeholders = ids.map(() => '?').join(', ')
    const res = await c.execute({
      sql: `
        SELECT li.id AS libraryItemId, COUNT(DISTINCT mp.userId) AS n
        FROM libraryItems li
        JOIN mediaProgresses mp
          ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
        WHERE li.id IN (${placeholders})
          AND li.mediaType = 'book'
          AND mp.isFinished = 1
        GROUP BY li.id
      `,
      args: ids,
    })
    const out = {}
    for (const row of res.rows) out[String(row.libraryItemId)] = Number(row.n) || 0
    return out
  } catch {
    return {}
  }
}

// Who finished a given library item: the finished-count join plus a users join
// to name each finisher. Same media-id hop as getFinishedCount (libraryItems ->
// books/mediaProgresses). Guests and inactive users are excluded. finishedAt is
// returned as a ms epoch (via Date.parse of the stored DATE text), null when it
// can't be parsed. Ordered newest finish first. Returns [] on any failure.
export async function getFinishedUsers(libraryItemId) {
  if (!libraryItemId) return []
  const c = await ensureClient()
  if (!c) return []
  return cached(`finishedUsers:${libraryItemId}`, async () => {
    try {
      const res = await c.execute({
        sql: `
          SELECT u.id AS userId, u.username AS username, mp.finishedAt AS finishedAt
          FROM libraryItems li
          JOIN mediaProgresses mp
            ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
          JOIN users u ON u.id = mp.userId
          WHERE li.id = ?
            AND li.mediaType = 'book'
            AND mp.isFinished = 1
            AND u.type != 'guest'
            AND u.isActive = 1
          ORDER BY mp.finishedAt DESC
        `,
        args: [libraryItemId],
      })
      return res.rows.map((row) => {
        const raw = row.finishedAt
        const ms = raw != null ? Date.parse(String(raw)) : NaN
        return {
          userId: String(row.userId),
          username: String(row.username ?? ''),
          finishedAt: Number.isNaN(ms) ? null : ms,
        }
      })
    } catch {
      return []
    }
  })
}

// Who else is on a library item: users partway through it (a started,
// unfinished progress row that moved within recentMs) plus everyone who has
// finished it, however long ago - a finish does not go stale the way a paused
// book does. Drives the player's "also reading" strip, which nudges people on
// the same book toward a club or a chat. Same user filter as getFinishedUsers.
// Dates are read in JS (Date.parse), so the stored shape does not matter.
// Ordered: people still reading, furthest along first, then people who
// finished, most recent first (no date at all sorts last).
// Returns [] on any failure.
export async function getBookReaders(libraryItemId, recentMs = 45 * 24 * 60 * 60 * 1000) {
  if (!libraryItemId) return []
  const c = await ensureClient()
  if (!c) return []
  return cached(`bookReaders:${libraryItemId}:${recentMs}`, async () => {
    try {
      const res = await c.execute({
        sql: `
          SELECT u.id AS userId, u.username AS username, mp.currentTime AS currentTime,
                 mp.duration AS duration, mp.isFinished AS isFinished,
                 mp.finishedAt AS finishedAt, mp.updatedAt AS updatedAt
          FROM libraryItems li
          JOIN mediaProgresses mp
            ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
          JOIN users u ON u.id = mp.userId
          WHERE li.id = ?
            AND li.mediaType = 'book'
            AND (mp.isFinished = 1 OR mp.currentTime > 0)
            AND u.type != 'guest'
            AND u.isActive = 1
        `,
        args: [libraryItemId],
      })
      const cutoff = Date.now() - recentMs
      const parse = (raw) => (raw != null ? Date.parse(String(raw)) : NaN)
      const reading = []
      const finished = []
      for (const row of res.rows) {
        const isFinished = Number(row.isFinished) === 1
        const updated = parse(row.updatedAt)
        const finishedAt = parse(row.finishedAt)
        const at = isFinished && !Number.isNaN(finishedAt) ? finishedAt : updated
        if (!isFinished && (Number.isNaN(at) || at < cutoff)) continue
        const reader = {
          userId: String(row.userId),
          username: String(row.username ?? ''),
          currentTime: row.currentTime == null ? null : Number(row.currentTime),
          duration: row.duration == null ? null : Number(row.duration),
          isFinished,
          updatedAt: Number.isNaN(at) ? 0 : at,
        }
        ;(isFinished ? finished : reading).push(reader)
      }
      const frac = (r) => (r.duration && r.duration > 0 ? (r.currentTime ?? 0) / r.duration : 0)
      reading.sort((a, b) => frac(b) - frac(a))
      finished.sort((a, b) => b.updatedAt - a.updatedAt)
      return [...reading, ...finished]
    } catch {
      return []
    }
  })
}

// Bulk variant for shelves:
// { libraryItemId: [{ userId, username, finishedAt, status }] } for the ids
// asked for. Includes both finishers (status 'finished') and in-progress
// readers (started but not finished; status 'reading', finishedAt null). Items
// with no readers are omitted (callers default missing to []). Same user filter
// as getFinishedUsers. Finishers are listed first (newest finish first), then
// in-progress readers; a user who is both for one item appears once as
// 'finished'. Returns {} on any failure.
export async function getFinishedUsersBulk(libraryItemIds = []) {
  const ids = [...new Set(libraryItemIds.filter(Boolean))]
  if (!ids.length) return {}
  const c = await ensureClient()
  if (!c) return {}
  try {
    const placeholders = ids.map(() => '?').join(', ')
    const res = await c.execute({
      sql: `
        SELECT li.id AS libraryItemId, u.id AS userId, u.username AS username,
               mp.finishedAt AS finishedAt, mp.isFinished AS isFinished
        FROM libraryItems li
        JOIN mediaProgresses mp
          ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
        JOIN users u ON u.id = mp.userId
        WHERE li.id IN (${placeholders})
          AND li.mediaType = 'book'
          -- There is no progress column (ABS keeps the fraction in extraData and
          -- refreshes it when a writer sends one); the live position is the truth.
          AND (mp.isFinished = 1 OR mp.currentTime > 0)
          AND u.type != 'guest'
          AND u.isActive = 1
        ORDER BY mp.isFinished DESC, mp.finishedAt DESC
      `,
      args: ids,
    })
    const out = {}
    const seen = new Set() // itemId|userId - finished row wins (ordered first)
    for (const row of res.rows) {
      const key = String(row.libraryItemId)
      const userId = String(row.userId)
      const dedupeKey = `${key}|${userId}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const finished = Number(row.isFinished) === 1
      const raw = row.finishedAt
      const ms = raw != null ? Date.parse(String(raw)) : NaN
      ;(out[key] = out[key] || []).push({
        userId,
        username: String(row.username ?? ''),
        finishedAt: finished && !Number.isNaN(ms) ? ms : null,
        status: finished ? 'finished' : 'reading',
      })
    }
    return out
  } catch {
    return {}
  }
}

// --- Listening-now presence ------------------------------------------------
//
// Who is actively listening to a book right now-ish, derived ONLY from
// playbackSessions.updatedAt (server-sync-driven, moves forward as ABS records
// listen time) - never mediaProgresses.updatedAt, which the client can set
// arbitrarily (even backwards). The item is resolved from the session's
// extraData.libraryItemId (present on modern sessions), falling back to the
// libraryItems.mediaId hop for older rows whose extraData lacks it.
//
// playbackSessions.updatedAt is a Sequelize DATE stored as text. There is no
// datetime()-safe cutoff we can trust across shapes, so we compare
// lexicographically against a cutoff string built in the SAME textual shape as a
// real stored value: probe one updatedAt, discover its format, and format the
// cutoff to match. If the probe fails (no rows, or an unrecognised shape),
// presence just hides ([]).
//
// Guests/inactive users excluded; books only. TTL-cached like getLeaderboard.

let listenFormat = null // null=unprobed, false=unusable, or a formatter fn(Date)->string

// Probe one playbackSessions.updatedAt and return a formatter that renders a JS
// Date as a cutoff string in the SAME textual shape, for a lexicographic >=.
// ABS/Sequelize stores DATE either as ISO 'YYYY-MM-DDTHH:MM:SS.sssZ' or as
// 'YYYY-MM-DD HH:MM:SS.sss +00:00' depending on dialect/version. Both are
// lexicographically ordered by the leading 'YYYY-MM-DD HH:MM:SS' prefix, so we
// only need to match the date/time separator (T vs space). Returns false if the
// stored text isn't a recognised leading-timestamp shape.
async function probeListenFormat(c) {
  if (listenFormat !== null) return listenFormat
  try {
    const res = await c.execute(`
      SELECT updatedAt FROM playbackSessions
      WHERE updatedAt IS NOT NULL
      LIMIT 1
    `)
    const sample = res.rows[0]?.updatedAt
    if (sample == null) {
      appLog.info('absdb', 'listen-format probe: no playbackSessions.updatedAt to sample')
      return (listenFormat = false)
    }
    const text = String(sample)
    // Must lead with YYYY-MM-DD then a 'T' or ' ' separator then HH:MM:SS.
    const m = /^\d{4}-\d{2}-\d{2}([T ])\d{2}:\d{2}:\d{2}/.exec(text)
    if (!m) {
      // Presence (listening-now) can't window without this; the profile hero
      // still works, it just can't report isLive. Log the actual shape so the
      // regex can be widened rather than guessed at.
      appLog.warn(
        'absdb',
        `listen-format probe: unrecognised updatedAt shape ${JSON.stringify(text.slice(0, 40))}`,
      )
      return (listenFormat = false)
    }
    const sep = m[1] // 'T' (ISO) or ' ' (space-separated)
    listenFormat = (date) => {
      // 'YYYY-MM-DDTHH:MM:SS' in UTC; the fractional/zone tail is irrelevant to a
      // >= compare on a prefix, and a truncated cutoff still bounds correctly.
      const iso = date.toISOString().slice(0, 19) // 'YYYY-MM-DDTHH:MM:SS'
      return sep === ' ' ? iso.replace('T', ' ') : iso
    }
    return listenFormat
  } catch {
    return (listenFormat = false)
  }
}

// For each of the given library items, the eligible users whose latest playback
// session updated within cutoffMs. Returns [] on any failure or when the date
// format can't be probed. Bounded by the id set; the whole result is TTL-cached
// per (sorted ids, cutoff bucket) so a shelf render collapses into one scan.
export async function getActiveListeners(libraryItemIds = [], cutoffMs = 3 * 60 * 1000) {
  const ids = [...new Set(libraryItemIds.filter(Boolean))]
  if (!ids.length) return []
  const c = await ensureClient()
  if (!c) return []
  // Bucket the cutoff to the cache TTL so keys are stable within a window.
  const bucket = Math.floor(Date.now() / CACHE_TTL_MS)
  return cached(`activeListeners:${bucket}:${cutoffMs}:${[...ids].sort().join(',')}`, async () => {
    const fmt = await probeListenFormat(c)
    if (!fmt) return []
    const cutoff = fmt(new Date(Date.now() - cutoffMs))
    try {
      const placeholders = ids.map(() => '?').join(', ')
      // Resolve each session's library item, preferring extraData.libraryItemId
      // and falling back to the libraryItems.mediaId hop. The CASE WHEN around
      // json_extract is load-bearing: a bare `json_valid(e) AND json_extract(e)`
      // still aborts the whole query with "malformed JSON" on a bad row, since
      // SQLite doesn't promise to short-circuit AND. Filtering on the resolved
      // id (not per-branch) also means a row can't slip through both branches.
      const res = await c.execute({
        sql: `
          SELECT DISTINCT libraryItemId, userId, username FROM (
            SELECT
              COALESCE(
                CASE WHEN json_valid(ps.extraData) = 1
                     THEN json_extract(ps.extraData, '$.libraryItemId')
                END,
                li.id
              ) AS libraryItemId,
              u.id AS userId, u.username AS username
            FROM playbackSessions ps
            JOIN users u ON u.id = ps.userId
            LEFT JOIN libraryItems li
              ON li.mediaId = ps.mediaItemId AND li.mediaType = 'book'
            WHERE ps.mediaItemType = 'book'
              AND ps.updatedAt >= ?
              AND u.type != 'guest'
              AND u.isActive = 1
          )
          WHERE libraryItemId IN (${placeholders})
        `,
        args: [cutoff, ...ids],
      })
      const out = []
      for (const row of res.rows) {
        const libraryItemId = row.libraryItemId == null ? '' : String(row.libraryItemId)
        if (!libraryItemId) continue
        out.push({
          libraryItemId,
          userId: String(row.userId),
          username: String(row.username ?? ''),
        })
      }
      return out
    } catch (err) {
      appLog.error('absdb', `activeListeners failed: ${err?.message ?? err}`)
      return []
    }
  })
}

// Items at least one person has started and not finished, most recently listened
// first, optionally only those listened to since a 'YYYY-MM-DD' day. [] when ABS's
// database is not mapped.
export async function getInProgressItemIds(since = '') {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute({
      sql: `
      SELECT li.id AS id, MAX(mp.updatedAt) AS at
      FROM mediaProgresses mp
      JOIN libraryItems li ON li.mediaId = mp.mediaItemId AND li.mediaType = 'book'
      WHERE mp.mediaItemType = 'book' AND mp.isFinished = 0 AND mp.currentTime > 0
        AND mp.updatedAt >= ?
      GROUP BY li.id ORDER BY at DESC
    `,
      args: [since],
    })
    return res.rows.map((r) => String(r.id))
  } catch {
    return []
  }
}

// --- Per-book progress (for clubs + the notes finished-bypass) -------------

// Per-member progress in one library item, from mediaProgresses (same media-id
// hop as the finished queries). Returns a Map userId -> { currentTime, duration,
// isFinished, updatedAt } for the requested users who have a progress row.
// Missing users are absent (callers default to null). Returns an empty Map on
// any failure. Not cached: club detail is a per-request read of a small set.
export async function getMemberProgress(userIds = [], libraryItemId) {
  const ids = [...new Set(userIds.filter(Boolean))]
  if (!ids.length || !libraryItemId) return new Map()
  const c = await ensureClient()
  if (!c) return new Map()
  try {
    const placeholders = ids.map(() => '?').join(', ')
    const res = await c.execute({
      sql: `
        SELECT mp.userId AS userId, mp.currentTime AS currentTime,
               mp.duration AS duration, mp.isFinished AS isFinished,
               mp.updatedAt AS updatedAt
        FROM libraryItems li
        JOIN mediaProgresses mp
          ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
        WHERE li.id = ? AND li.mediaType = 'book'
          AND mp.userId IN (${placeholders})
      `,
      args: [libraryItemId, ...ids],
    })
    const out = new Map()
    for (const row of res.rows) {
      const raw = row.updatedAt
      const ms = raw != null ? Date.parse(String(raw)) : NaN
      out.set(String(row.userId), {
        currentTime: row.currentTime == null ? null : Number(row.currentTime),
        duration: row.duration == null ? null : Number(row.duration),
        isFinished: Boolean(row.isFinished),
        updatedAt: Number.isNaN(ms) ? null : ms,
      })
    }
    return out
  } catch {
    return new Map()
  }
}

// Per-member progress across MANY library items at once, for the club reach
// ("book 5 of 12") badges. Returns Map<userId, Map<libraryItemId, { currentTime,
// duration, isFinished }>>; users or items with no row are simply absent. Same
// shape per entry as getMemberProgress, one query instead of N.
export async function getMemberProgressMulti(userIds = [], libraryItemIds = []) {
  const ids = [...new Set(userIds.filter(Boolean))]
  const items = [...new Set(libraryItemIds.filter(Boolean))]
  if (!ids.length || !items.length) return new Map()
  const c = await ensureClient()
  if (!c) return new Map()
  try {
    const userPh = ids.map(() => '?').join(', ')
    const itemPh = items.map(() => '?').join(', ')
    const res = await c.execute({
      sql: `
        SELECT li.id AS libraryItemId, mp.userId AS userId, mp.currentTime AS currentTime,
               mp.duration AS duration, mp.isFinished AS isFinished
        FROM libraryItems li
        JOIN mediaProgresses mp
          ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
        WHERE li.id IN (${itemPh}) AND li.mediaType = 'book'
          AND mp.userId IN (${userPh})
      `,
      args: [...items, ...ids],
    })
    const out = new Map()
    for (const row of res.rows) {
      const userId = String(row.userId)
      let perUser = out.get(userId)
      if (!perUser) {
        perUser = new Map()
        out.set(userId, perUser)
      }
      perUser.set(String(row.libraryItemId), {
        currentTime: row.currentTime == null ? null : Number(row.currentTime),
        duration: row.duration == null ? null : Number(row.duration),
        isFinished: Boolean(row.isFinished),
      })
    }
    return out
  } catch {
    return new Map()
  }
}

// The caller's own progress in one library item: { currentTime, duration,
// isFinished } or null when there's no row (or the db is unavailable). Used for
// the notes finished-bypass and the position clamp.
export async function getSelfProgress(userId, libraryItemId) {
  if (!userId || !libraryItemId) return null
  const c = await ensureClient()
  if (!c) return null
  try {
    const res = await c.execute({
      sql: `
        SELECT mp.currentTime AS currentTime, mp.duration AS duration,
               mp.isFinished AS isFinished
        FROM libraryItems li
        JOIN mediaProgresses mp
          ON mp.mediaItemId = li.mediaId AND mp.mediaItemType = 'book'
        WHERE li.id = ? AND li.mediaType = 'book' AND mp.userId = ?
        LIMIT 1
      `,
      args: [libraryItemId, userId],
    })
    const row = res.rows[0]
    if (!row) return null
    return {
      currentTime: row.currentTime == null ? null : Number(row.currentTime),
      duration: row.duration == null ? null : Number(row.duration),
      isFinished: Boolean(row.isFinished),
    }
  } catch {
    return null
  }
}

// Aggregate the genres of every book the given users have FINISHED, into a
// { genre -> count } map. Drives the club "all members' finished books"
// recommendation basis: one book finished by two members counts its genres
// twice, so genres the whole club reads rise to the top. Genres are a JSON text
// array on books.genres; SQLite has no portable JSON-array unnest we can rely
// on across libSQL versions, so we read the raw JSON per finished row and count
// in JS (the finished set for a handful of members is small). Guests/inactive
// users are excluded, matching the leaderboard. Returns {} on any failure or
// when the db isn't mounted. Not cached: recommendation is a deliberate action.
export async function getFinishedGenresForUsers(userIds = []) {
  const ids = [...new Set(userIds.filter(Boolean))]
  if (!ids.length) return {}
  const c = await ensureClient()
  if (!c) return {}
  try {
    const placeholders = ids.map(() => '?').join(', ')
    const res = await c.execute({
      sql: `
        SELECT b.genres AS genres
        FROM mediaProgresses mp
        JOIN books b ON b.id = mp.mediaItemId
        JOIN users u ON u.id = mp.userId
        WHERE mp.isFinished = 1
          AND mp.mediaItemType = 'book'
          AND mp.userId IN (${placeholders})
          AND u.type != 'guest'
          AND u.isActive = 1
      `,
      args: ids,
    })
    const counts = {}
    for (const row of res.rows) {
      const raw = row.genres
      if (raw == null) continue
      let list
      try {
        list = typeof raw === 'string' ? JSON.parse(raw) : raw
      } catch {
        continue
      }
      if (!Array.isArray(list)) continue
      for (const g of list) {
        if (typeof g !== 'string' || !g) continue
        counts[g] = (counts[g] || 0) + 1
      }
    }
    return counts
  } catch {
    return {}
  }
}

// A book's chapter list (books.chapters JSON), so notes can render
// "Chapter 14 - 1:02:05" on clients that don't hold the chapter list. Resolved
// via the libraryItems.mediaId hop. Returns [] on any failure or when absent.
export async function getChapters(libraryItemId) {
  if (!libraryItemId) return []
  const c = await ensureClient()
  if (!c) return []
  return cached(`chapters:${libraryItemId}`, async () => {
    try {
      const res = await c.execute({
        sql: `
          SELECT b.chapters AS chapters
          FROM libraryItems li
          JOIN books b ON b.id = li.mediaId
          WHERE li.id = ? AND li.mediaType = 'book'
          LIMIT 1
        `,
        args: [libraryItemId],
      })
      const raw = res.rows[0]?.chapters
      if (raw == null) return []
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  })
}

// --- Series enumeration (for the series-roster job) ------------------------
//
// The whole library's series membership, read straight from ABS's own tables so
// a background job can enumerate every series and the books owned in each WITHOUT
// any user token or per-item API call. ABS stores series membership in the
// bookSeries join (bookId, seriesId, sequence), the series name in series.name,
// and each book's Audible id in books.asin - so we can compute a library-wide
// "owned" fact (does the library hold this ASIN / this sequence / this title in
// the series) that isn't per-user.

// Every distinct series in the library: { seriesId, name }. Ordered by name.
// [] on any failure or when the ABS db isn't mounted.
export async function getAllSeries() {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute(`
      SELECT DISTINCT s.id AS seriesId, s.name AS name
      FROM series s
      JOIN bookSeries bs ON bs.seriesId = s.id
      WHERE s.name IS NOT NULL AND s.name != ''
      ORDER BY s.name
    `)
    return res.rows.map((r) => ({ seriesId: String(r.seriesId), name: String(r.name) }))
  } catch {
    return []
  }
}

// The books the library owns in one series: { asin, title, sequence, author }.
// asin/title/author may be '' when ABS has none. sequence is ABS's
// bookSeries.sequence (a string, e.g. "4" or "2.5") or ''. author is the first
// author name via the bookAuthors join (same join readImportInventory uses) and
// is what disambiguates two same-named series when resolving the Audible match.
// [] on any failure.
export async function getOwnedSeriesBooks(seriesId) {
  if (!seriesId) return []
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute({
      sql: `
        SELECT b.asin AS asin, b.title AS title, bs.sequence AS sequence,
               (SELECT a.name FROM authors a
                  JOIN bookAuthors ba ON ba.authorId = a.id
                 WHERE ba.bookId = b.id LIMIT 1) AS author
        FROM bookSeries bs
        JOIN books b ON b.id = bs.bookId
        WHERE bs.seriesId = ?
      `,
      args: [seriesId],
    })
    return res.rows.map((r) => ({
      asin: r.asin == null ? '' : String(r.asin),
      title: r.title == null ? '' : String(r.title),
      sequence: r.sequence == null ? '' : String(r.sequence),
      author: r.author == null ? '' : String(r.author),
    }))
  } catch {
    return []
  }
}

// Every series' owned books in one read, keyed by ABS series id: the bulk form of
// getOwnedSeriesBooks, so the series grid can re-stamp ownership for hundreds of
// series without a query each. Entries are { asin, title, sequence }. An empty
// map on any failure, which callers treat as "use the stored flags".
export async function getOwnedBooksBySeries() {
  const out = new Map()
  const c = await ensureClient()
  if (!c) return out
  try {
    const res = await c.execute(`
      SELECT bs.seriesId AS seriesId, b.asin AS asin, b.title AS title, bs.sequence AS sequence
      FROM bookSeries bs
      JOIN books b ON b.id = bs.bookId
    `)
    for (const r of res.rows) {
      const seriesId = String(r.seriesId)
      const book = {
        asin: r.asin == null ? '' : String(r.asin),
        title: r.title == null ? '' : String(r.title),
        sequence: r.sequence == null ? '' : String(r.sequence),
      }
      const list = out.get(seriesId)
      if (list) list.push(book)
      else out.set(seriesId, [book])
    }
  } catch {
    out.clear()
  }
  return out
}

// ABS stores timestamps as text like "2026-11-24 15:12:51.821 +00:00". Parse that
// shape explicitly rather than trusting Date.parse's leniency. null if unreadable.
export function absTimestampMs(v) {
  if (v == null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim()
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s)
  const iso = m
    ? `${m[1]}T${m[2]}${m[3] ? (m[3] === 'Z' ? 'Z' : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')) : 'Z'}`
    : s
  const n = Date.parse(iso)
  return Number.isFinite(n) ? n : null
}

// Every book in the library as { title, author, asin, addedAt } - the owned side
// of a title+author ownership match, for books whose library copy has no ASIN (or
// a different edition's). author is the first author. addedAt (ms) is when the
// library first held it (earliest item), so "now in your library" alerts can
// tell a real arrival from a book that only just started MATCHING. [] on failure.
export async function getOwnedBookIdentities() {
  const c = await ensureClient()
  if (!c) return []
  try {
    const res = await c.execute(`
      SELECT b.id AS id, b.title AS title, b.asin AS asin,
             (SELECT a.name FROM authors a
                JOIN bookAuthors ba ON ba.authorId = a.id
               WHERE ba.bookId = b.id LIMIT 1) AS author
        FROM books b
    `)
    // Added dates in their own query: if it fails, ownership still works and the
    // dates read as unknown (which only ever makes alerts quieter).
    const added = new Map()
    try {
      const dates = await c.execute(
        `SELECT mediaId, MIN(createdAt) AS addedAt FROM libraryItems GROUP BY mediaId`,
      )
      for (const r of dates.rows) added.set(String(r.mediaId), absTimestampMs(r.addedAt))
    } catch {
      // older or partial schema: no dates
    }
    return res.rows.map((r) => ({
      title: r.title == null ? '' : String(r.title),
      author: r.author == null ? '' : String(r.author),
      asin: r.asin == null ? '' : String(r.asin),
      addedAt: added.get(String(r.id)) ?? null,
    }))
  } catch {
    return []
  }
}

// The set of all book ASINs held in the library (lowercased). Loaded once by the
// release-notification job to detect when a followed book has landed in ABS.
export async function getOwnedAsins() {
  const set = new Set()
  const c = await ensureClient()
  if (!c) return set
  try {
    const res = await c.execute(`SELECT asin FROM books WHERE asin IS NOT NULL AND asin != ''`)
    for (const r of res.rows) if (r.asin) set.add(String(r.asin).toLowerCase())
  } catch {
    // Return whatever we have; a missing table just means no matches.
  }
  return set
}

// Resolve a book by its Audible ASIN to its library-item id, for a push
// deep-link once the followed book is in the library - and for the auto-queue
// path, which needs a full QueueEntry (id + title + author + runtime seconds).
// null when not present.
export async function getLibraryItemByAsin(asin) {
  if (!asin) return null
  const c = await ensureClient()
  if (!c) return null
  try {
    const res = await c.execute({
      sql: `
        SELECT li.id AS libraryItemId, b.title AS title, b.duration AS dur,
               (SELECT a.name FROM authors a
                  JOIN bookAuthors ba ON ba.authorId = a.id
                 WHERE ba.bookId = b.id LIMIT 1) AS author
        FROM books b
        JOIN libraryItems li ON li.mediaId = b.id
        WHERE lower(b.asin) = ?
        LIMIT 1
      `,
      args: [String(asin).toLowerCase()],
    })
    const row = res.rows[0]
    if (!row) return null
    const dur = Number(row.dur)
    return {
      libraryItemId: row.libraryItemId == null ? null : String(row.libraryItemId),
      title: row.title == null ? '' : String(row.title),
      author: row.author == null ? '' : String(row.author),
      // Absent rather than 0 when unknown: a queue total built from these is a
      // floor, and a stored 0 would read as a book of no length.
      durationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
    }
  } catch {
    return null
  }
}

export const ABS_DB_PATH_RESOLVED = ABS_DB_PATH
