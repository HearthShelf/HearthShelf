// Series-follow suggestions for the signed-in reader.
//
//   GET  /hs/series-suggestions                       -> { suggestions: [...] }
//   POST /hs/series-suggestions/dismiss { absSeriesId } -> { ok: true }
//
// Following a suggestion is a normal POST /hs/subscriptions; that route clears
// the matching tray row. Per-user, no admin gate.

import { json, readBody } from '../lib/http.js'
import { listSeriesSuggestions, dismissSeriesSuggestion } from '../lib/seriesSuggestions.js'

const MAX_ID_LEN = 256

export async function handleSeriesSuggestions(req, res, url, ctx) {
  const p = url.pathname
  if (p !== '/hs/series-suggestions' && p !== '/hs/series-suggestions/dismiss') return false
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)

  if (p === '/hs/series-suggestions') {
    if (req.method !== 'GET') return (json(res, 405, { error: 'method_not_allowed' }), true)
    const suggestions = await listSeriesSuggestions(ctx.serverId, ctx.userId)
    return (json(res, 200, { suggestions }), true)
  }

  if (req.method !== 'POST') return (json(res, 405, { error: 'method_not_allowed' }), true)
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return (json(res, 400, { error: 'invalid_body' }), true)
  }
  const id = body?.absSeriesId
  if (typeof id !== 'string' || !id || id.length > MAX_ID_LEN) {
    return (json(res, 400, { error: 'invalid_series' }), true)
  }
  await dismissSeriesSuggestion(ctx.serverId, ctx.userId, id)
  return (json(res, 200, { ok: true }), true)
}
