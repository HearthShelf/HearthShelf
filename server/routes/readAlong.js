// Read with audio timings for the readers.
//
//   GET /hs/readalong         -> { items: [itemId] }: the books that have them
//   GET /hs/readalong/:itemId -> { available: true, timings } or
//                                { available: false, reason: 'none' | 'book_changed' }
//
// The item is fetched from ABS AS THE CALLER, so library permissions apply.

import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
import { json } from '../lib/http.js'
import { readAlongState } from '../lib/readAlongState.js'
import { loadReadAlong, readAlongSource, sourceMatches } from '../lib/readAlongStore.js'

const gzipAsync = promisify(gzip)
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

// A long book's timings are a few hundred KB of digits, which shrink to well
// under half. nginx only compresses what it is configured to.
async function sendTimings(req, res, body) {
  const accepts = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))
  const data = Buffer.from(JSON.stringify(body))
  const out = accepts ? await gzipAsync(data) : data
  res.writeHead(200, {
    'Content-Type': 'application/json',
    'Content-Length': out.length,
    Vary: 'Accept-Encoding',
    ...(accepts ? { 'Content-Encoding': 'gzip' } : {}),
  })
  res.end(out)
}

export async function handleReadAlong(req, res, url, ctx) {
  if (/^\/hs\/readalong\/?$/.test(url.pathname)) {
    if (req.method !== 'GET') return (json(res, 405, { error: 'method_not_allowed' }), true)
    if (!ctx?.absToken) return (json(res, 401, { error: 'unauthorized' }), true)
    // Only ids, which say nothing about a book the caller may not see.
    const { books } = await readAlongState.get()
    const items = Object.keys(books).filter((id) => books[id].status === 'ready')
    return (json(res, 200, { items }), true)
  }
  const m = url.pathname.match(/^\/hs\/readalong\/([^/]+)\/?$/)
  if (!m) return false
  if (req.method !== 'GET') return (json(res, 405, { error: 'method_not_allowed' }), true)
  if (!ctx?.absToken) return (json(res, 401, { error: 'unauthorized' }), true)
  const itemId = m[1]
  if (!ITEM_ID_RE.test(itemId)) return (json(res, 404, { error: 'unknown_item' }), true)

  // Most books have none, so answer those without asking ABS.
  const saved = await loadReadAlong(itemId)
  if (!saved) return (json(res, 200, { available: false, reason: 'none' }), true)

  let abs
  try {
    abs = await fetch(`${ctx.absUrl}/api/items/${encodeURIComponent(itemId)}?expanded=1`, {
      headers: { Authorization: `Bearer ${ctx.absToken}` },
    })
  } catch {
    return (json(res, 502, { error: 'abs_unreachable' }), true)
  }
  if (abs.status === 404) return (json(res, 404, { error: 'unknown_item' }), true)
  if (abs.status === 401 || abs.status === 403) {
    return (json(res, 403, { error: 'forbidden' }), true)
  }
  const item = abs.ok ? await abs.json().catch(() => null) : null
  if (!item?.id) return (json(res, 502, { error: 'abs_error' }), true)

  if (!sourceMatches(saved.source, readAlongSource(item))) {
    return (json(res, 200, { available: false, reason: 'book_changed' }), true)
  }
  await sendTimings(req, res, { available: true, timings: saved.timings })
  return true
}
