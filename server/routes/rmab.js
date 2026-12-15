// ReadMeABook acquisition proxy. Mounted under /hs/rmab/*. All paths require a
// valid ABS caller; the RMAB session (login-token -> JWT) is held server-side in
// ../rmab.js. Forwards search, request CRUD, cancel/retry, ebook companion,
// watch authors/series, and ignore.

import { json, readBody } from '../lib/http.js'
import { isRmabConfigured, rmabFetch } from '../rmab.js'
import { appLog } from '../lib/appLog.js'
import { isAdmin } from '../lib/context.js'
import { db, initDb } from '../db.js'
import { reserve } from '../ratelimit.js'

// RMAB sees one shared service account for every HearthShelf user, so it cannot
// tell whose request is whose. Ownership is recorded here when a request is
// made, and every read or change of a request is limited to its owner or an
// admin. Actions that change the shared account itself (watched authors and
// series, ignored books, ebook fetches, an admin-only RMAB action) are admins
// only. New requests are throttled per user.
const REQUEST_LIMIT = (process.env.RMAB_REQUEST_LIMIT || '').trim() || '20/day'

async function recordOwner(ctx, requestId) {
  await initDb()
  await db.execute({
    sql: `INSERT OR IGNORE INTO rmab_request_owners (server_id, request_id, user_id, created_at)
          VALUES (?, ?, ?, ?)`,
    args: [ctx.serverId, String(requestId), ctx.userId, Date.now()],
  })
}

async function ownedIds(ctx) {
  await initDb()
  const r = await db.execute({
    sql: `SELECT request_id FROM rmab_request_owners WHERE server_id = ? AND user_id = ?`,
    args: [ctx.serverId, ctx.userId],
  })
  return new Set(r.rows.map((row) => String(row.request_id)))
}

async function mayTouch(ctx, requestId) {
  if (isAdmin(ctx)) return true
  return (await ownedIds(ctx)).has(String(requestId))
}

// Requesting a book does NOT follow it. People request books for other people,
// so treating a request as "tell me when this arrives" filled Coming soon with
// books the requester is not waiting on. Following is the Follow button's job.

export async function handleRmab(req, res, url, ctx) {
  const p = url.pathname

  if (p === '/hs/rmab/config') {
    if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)
    return (json(res, 200, { configured: await isRmabConfigured() }), true)
  }

  if (!p.startsWith('/hs/rmab/')) return false
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)
  if (!(await isRmabConfigured())) return (json(res, 503, { error: 'rmab_unavailable' }), true)

  try {
    // Catalog search: GET /hs/rmab/search?q=...
    if (req.method === 'GET' && p === '/hs/rmab/search') {
      const q = url.searchParams.get('q') ?? url.searchParams.get('query') ?? ''
      const page = url.searchParams.get('page') ?? '1'
      const r = await rmabFetch(
        'GET',
        `/api/audiobooks/search?q=${encodeURIComponent(q)}&page=${encodeURIComponent(page)}`,
      )
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Submit a request: POST /hs/rmab/requests
    if (req.method === 'POST' && p === '/hs/rmab/requests') {
      let payload
      try {
        payload = JSON.parse(await readBody(req))
      } catch {
        return (json(res, 400, { error: 'invalid_body' }), true)
      }
      const quota = await reserve(ctx.serverId, ctx.userId, REQUEST_LIMIT, 'rmab')
      if (!quota.allowed) {
        return (json(res, 429, { error: 'rate_limited', limit: quota.limit, period: quota.period }), true)
      }
      const r = await rmabFetch('POST', '/api/requests', payload)
      if (r.body?.request?.id != null) await recordOwner(ctx, r.body.request.id)
      const asin = payload?.audiobook?.asin || 'unknown'
      if (r.status >= 200 && r.status < 300 && r.body?.success !== false) {
        appLog.info('readmeabook', `Request submitted (asin=${asin}, status=${r.status})`)
      } else {
        const reason = r.body?.error || r.body?.message || `HTTP ${r.status}`
        appLog.warn('readmeabook', `Request rejected (asin=${asin}, status=${r.status}): ${reason}`)
      }
      return (json(res, r.status, r.body ?? {}), true)
    }

    // List requests: GET /hs/rmab/requests?status=&take=&cursor=
    if (req.method === 'GET' && p === '/hs/rmab/requests') {
      const qs = url.search ? url.search : ''
      const r = await rmabFetch('GET', `/api/requests${qs}`)
      if (!isAdmin(ctx) && Array.isArray(r.body?.requests)) {
        // Non-admins see only their own requests. RMAB's counts cover every
        // request on the shared account, so they are recomputed from the
        // filtered page rather than passed through.
        const mine = await ownedIds(ctx)
        const requests = r.body.requests.filter((q) => mine.has(String(q.id)))
        const body = { ...r.body, requests }
        if (body.counts) {
          const counts = { all: requests.length }
          for (const key of Object.keys(body.counts)) if (key !== 'all') counts[key] = 0
          body.counts = counts
        }
        return (json(res, r.status, body), true)
      }
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Single request status: GET /hs/rmab/requests/:id
    const m = p.match(/^\/hs\/rmab\/requests\/([^/]+)$/)
    if (m && !(await mayTouch(ctx, m[1]))) {
      return (json(res, 404, { error: 'not_found' }), true)
    }
    if (req.method === 'GET' && m) {
      const r = await rmabFetch('GET', `/api/requests/${encodeURIComponent(m[1])}`)
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Cancel / retry a request: PATCH /hs/rmab/requests/:id { action }
    if (req.method === 'PATCH' && m) {
      let payload
      try {
        payload = JSON.parse(await readBody(req))
      } catch {
        return (json(res, 400, { error: 'invalid_body' }), true)
      }
      const action = payload?.action
      if (action !== 'cancel' && action !== 'retry') {
        return (json(res, 400, { error: 'invalid_action' }), true)
      }
      const r = await rmabFetch('PATCH', `/api/requests/${encodeURIComponent(m[1])}`, { action })
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Ebook companion: POST /hs/rmab/requests/:id/ebook -> fetch-ebook on the
    // completed parent audiobook request (RMAB admin role + ebook sources req'd).
    const me = p.match(/^\/hs\/rmab\/requests\/([^/]+)\/ebook$/)
    if (req.method === 'POST' && me) {
      if (!isAdmin(ctx)) return (json(res, 403, { error: 'forbidden' }), true)
      const r = await rmabFetch('POST', `/api/requests/${encodeURIComponent(me[1])}/fetch-ebook`)
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Everything below changes the shared RMAB account's own state.
    if (!isAdmin(ctx)) return (json(res, 403, { error: 'forbidden' }), true)

    // Watch authors: GET/POST /hs/rmab/watched-authors, DELETE .../:id
    if (p === '/hs/rmab/watched-authors') {
      if (req.method === 'GET') {
        const r = await rmabFetch('GET', '/api/user/watched-authors')
        return (json(res, r.status, r.body ?? {}), true)
      }
      if (req.method === 'POST') {
        let payload
        try {
          payload = JSON.parse(await readBody(req))
        } catch {
          return (json(res, 400, { error: 'invalid_body' }), true)
        }
        const r = await rmabFetch('POST', '/api/user/watched-authors', payload)
        return (json(res, r.status, r.body ?? {}), true)
      }
    }
    const wa = p.match(/^\/hs\/rmab\/watched-authors\/([^/]+)$/)
    if (req.method === 'DELETE' && wa) {
      const r = await rmabFetch('DELETE', `/api/user/watched-authors/${encodeURIComponent(wa[1])}`)
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Watch series: GET/POST /hs/rmab/watched-series, DELETE .../:id
    if (p === '/hs/rmab/watched-series') {
      if (req.method === 'GET') {
        const r = await rmabFetch('GET', '/api/user/watched-series')
        return (json(res, r.status, r.body ?? {}), true)
      }
      if (req.method === 'POST') {
        let payload
        try {
          payload = JSON.parse(await readBody(req))
        } catch {
          return (json(res, 400, { error: 'invalid_body' }), true)
        }
        const r = await rmabFetch('POST', '/api/user/watched-series', payload)
        return (json(res, r.status, r.body ?? {}), true)
      }
    }
    const ws = p.match(/^\/hs\/rmab\/watched-series\/([^/]+)$/)
    if (req.method === 'DELETE' && ws) {
      const r = await rmabFetch('DELETE', `/api/user/watched-series/${encodeURIComponent(ws[1])}`)
      return (json(res, r.status, r.body ?? {}), true)
    }

    // Ignore / un-ignore a catalog item: POST /hs/rmab/ignored, DELETE .../:id
    if (req.method === 'POST' && p === '/hs/rmab/ignored') {
      let payload
      try {
        payload = JSON.parse(await readBody(req))
      } catch {
        return (json(res, 400, { error: 'invalid_body' }), true)
      }
      const r = await rmabFetch('POST', '/api/user/ignored-audiobooks', payload)
      return (json(res, r.status, r.body ?? {}), true)
    }
    const ig = p.match(/^\/hs\/rmab\/ignored\/([^/]+)$/)
    if (req.method === 'DELETE' && ig) {
      const r = await rmabFetch(
        'DELETE',
        `/api/user/ignored-audiobooks/${encodeURIComponent(ig[1])}`,
      )
      return (json(res, r.status, r.body ?? {}), true)
    }
  } catch (err) {
    appLog.error('readmeabook', `Proxy request failed (${req.method} ${p}): ${String(err).slice(0, 300)}`)
    return (json(res, 502, { error: 'rmab_error' }), true)
  }

  return (json(res, 404, { error: 'not_found' }), true)
}
