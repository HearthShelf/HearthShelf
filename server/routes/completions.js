// Finished-books history. Mounted at /hs/completions.
//
//   GET   /hs/completions?limit=&offset=&view=&sort=&dir=&year=
//         -> { available, total, rows, counts, years }
//   PATCH /hs/completions { mediaItemId, action, finishedAt? } | { mediaItemId, completions }
//         -> { ok, ... }
//
// The caller's own finished books and the tools to correct them. Per-user, no
// admin gate - same posture as routes/stats.js. The list is the same set of
// books the Stats numbers count (see lib/finishedLog.js).
//
// `view`: 'counted' (default) is exactly what Stats counts; 'duplicates' is the
// books that look counted twice; 'uncounted' is finishes set aside, plus books
// that used to be finished and no longer are. `year` narrows to one year, the
// way "books this year" is counted.
//
// Corrections. A finish lives in AudiobookShelf, so fixing it has to happen
// there, as the caller; changing only our own log left the number wrong and the
// nightly job put the entry back.
//   uncount / count   leave it out of the numbers (it stays finished) / undo
//   unfinish          mark it not finished in ABS and drop it from the log
//   refinish          put back a finish that was lost by opening the book again
//   setDate           change when it was finished
//   { completions }   correct a re-read count; 0 means unfinish
//
// Depends on the read-only ABS db being mounted. On a slim install it reports
// available:false so the client can say "this server can't provide it" rather
// than showing an empty list, which would read as "you have finished nothing".

import { json, readBody } from '../lib/http.js'
import { absDbAvailable, getFinishedCountOnDay, refreshAbsDb } from '../lib/absdb.js'
import { acceptFinishDate, adjustCompletionsForUser } from '../lib/bookCompletionsStore.js'
import { getFinishedLog, sortFinished } from '../lib/finishedLog.js'
import { setDailyFinished } from '../lib/statsHistoryStore.js'
import { setCounted } from '../lib/uncountedFinishes.js'

const DEFAULT_LIMIT = 25
const MAX_LIMIT = 100
const ACTIONS = new Set(['count', 'uncount', 'unfinish', 'refinish', 'setDate'])

export async function handleCompletions(req, res, url, ctx) {
  if (url.pathname !== '/hs/completions') return false
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)

  if (req.method === 'PATCH') return (await patchCompletion(req, res, ctx), true)
  if (req.method !== 'GET') return (json(res, 405, { error: 'method_not_allowed' }), true)

  if (!(await absDbAvailable())) {
    return (json(res, 200, { available: false, total: 0, rows: [] }), true)
  }

  const q = url.searchParams
  const limit = clampInt(q.get('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT)
  const offset = clampInt(q.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER)
  const view = q.get('view')
  const sort = q.get('sort') || 'finished'
  const dir = q.get('dir') || (sort === 'finished' || sort === 'length' ? 'desc' : 'asc')
  const year = clampInt(q.get('year'), 0, 0, 9999)

  const all = await getFinishedLog(ctx.userId)
  const counted = all.filter((r) => r.counted)
  const duplicates = counted.filter((r) => r.duplicateGroup)
  const uncounted = all.filter((r) => !r.counted)

  let rows
  if (view === 'duplicates') {
    // Copies of one book stay together whatever the sort.
    rows = sortFinished(duplicates, 'finished', 'asc').sort((a, b) =>
      a.duplicateGroup < b.duplicateGroup ? -1 : a.duplicateGroup > b.duplicateGroup ? 1 : 0,
    )
  } else if (view === 'uncounted') {
    rows = sortFinished(uncounted, sort, dir)
  } else {
    rows = sortFinished(year ? counted.filter((r) => r.year === year) : counted, sort, dir)
    // A client from before `view` opens every row, so it cannot be handed a book
    // that has left the library.
    if (!view) rows = rows.filter((r) => r.libraryItemId)
  }

  const years = new Map()
  for (const r of counted) if (r.year) years.set(r.year, (years.get(r.year) ?? 0) + 1)

  return (
    json(res, 200, {
      available: true,
      total: rows.length,
      rows: rows.slice(offset, offset + limit).map(({ progressId: _id, sequence: _s, ...r }) => r),
      counts: {
        counted: counted.length,
        duplicates: duplicates.length - new Set(duplicates.map((r) => r.duplicateGroup)).size,
        uncounted: uncounted.length,
      },
      years: [...years].map(([y, count]) => ({ year: y, count })).sort((a, b) => b.year - a.year),
    }),
    true
  )
}

function clampInt(raw, fallback, min, max) {
  const n = Number.parseInt(raw ?? '', 10)
  if (Number.isNaN(n)) return fallback
  return Math.max(min, Math.min(max, n))
}

/** Change the caller's own progress in ABS, with their own token. */
async function absProgress(ctx, method, id, body) {
  const res = await fetch(`${ctx.absUrl}/api/me/progress/${encodeURIComponent(id)}`, {
    method,
    headers: { Authorization: `Bearer ${ctx.absToken}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).catch(() => null)
  return res?.ok === true
}

const dayOf = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : null)

/**
 * Correct one finished book. Scoped to the caller by construction: the book has
 * to be in their own log, our writes take user_id from ctx, and ABS applies the
 * change under their own token.
 */
async function patchCompletion(req, res, ctx) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return json(res, 400, { error: 'bad_json' })
  }
  const mediaItemId = typeof body?.mediaItemId === 'string' ? body.mediaItemId.trim() : ''
  if (!mediaItemId) return json(res, 400, { error: 'media_item_id_required' })

  let action = body.action
  if (action === undefined) {
    const completions = Number(body.completions)
    if (body.completions == null || !Number.isFinite(completions)) {
      return json(res, 400, { error: 'completions_required' })
    }
    if (completions > 0) {
      const result = await adjustCompletionsForUser({
        userId: ctx.userId,
        mediaItemId,
        completions,
      })
      // Null means there was no such row for this user - either it never existed
      // or it belongs to someone else. Same answer either way, deliberately.
      if (!result) return json(res, 404, { error: 'not_found' })
      return json(res, 200, { ok: true, ...result })
    }
    action = 'unfinish'
  }
  if (!ACTIONS.has(action)) return json(res, 400, { error: 'unknown_action' })

  if (!(await absDbAvailable())) return json(res, 503, { error: 'unavailable' })
  const row = (await getFinishedLog(ctx.userId)).find((r) => r.mediaItemId === mediaItemId)
  if (!row) return json(res, 404, { error: 'not_found' })

  let finishedAt = row.lastFinishedAt
  if (action === 'setDate') {
    finishedAt = Number(body.finishedAt)
    // A day of slack, so "today" is accepted from a timezone ahead of ours.
    if (!(finishedAt > 0) || finishedAt > Date.now() + 24 * 60 * 60 * 1000) {
      return json(res, 400, { error: 'bad_date' })
    }
  }

  if (action === 'count' || action === 'uncount') {
    if (!row.stillFinished) return json(res, 409, { error: 'not_finished' })
    await setCounted(ctx.userId, mediaItemId, action === 'count')
  } else if (action === 'unfinish') {
    // A book that has left the library has no item to update, only a progress
    // row. One ABS no longer marks finished is only in our log.
    const ok = !row.stillFinished
      ? true
      : row.libraryItemId
        ? await absProgress(ctx, 'PATCH', row.libraryItemId, { isFinished: false })
        : await absProgress(ctx, 'DELETE', row.progressId)
    if (!ok) return json(res, 502, { error: 'abs_rejected' })
    await adjustCompletionsForUser({ userId: ctx.userId, mediaItemId, completions: 0 })
    await setCounted(ctx.userId, mediaItemId, true)
  } else {
    if (!row.libraryItemId) return json(res, 409, { error: 'not_in_library' })
    const ok = await absProgress(ctx, 'PATCH', row.libraryItemId, {
      isFinished: true,
      ...(finishedAt ? { finishedAt } : {}),
    })
    if (!ok) return json(res, 502, { error: 'abs_rejected' })
    await acceptFinishDate({
      userId: ctx.userId,
      mediaItemId,
      finishedAt: finishedAt || Date.now(),
    })
  }

  await refreshAbsDb()
  // The day-by-day history behind "books per month" was counted when each day
  // was new, so recount the days this touched.
  for (const day of new Set([dayOf(row.lastFinishedAt), dayOf(finishedAt)])) {
    if (!day) continue
    const booksFinished = await getFinishedCountOnDay(ctx.userId, day)
    await setDailyFinished({ userId: ctx.userId, date: day, booksFinished })
  }
  return json(res, 200, { ok: true, mediaItemId, action })
}
