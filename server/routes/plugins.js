// Plugins: features an admin adds to this server with one click (admin only).
// Adding one downloads its program and starts its job; each is on its own, and
// removing one leaves the others, and everything already made, alone.
//
//   GET  /hs/plugins                          -> { plugins: [status] }
//   POST /hs/plugins/:id/add                  -> turn on and start
//   POST /hs/plugins/:id/retry                -> try the books that failed again
//   POST /hs/plugins/:id/remove               -> stop and delete the program
//   GET  /hs/plugins/audio-text/books/:itemId -> { enabled, status, reason, progress }
//   POST /hs/plugins/audio-text/books/:itemId -> write an ebook for this book next

import { json } from '../lib/http.js'
import { isAdmin } from '../lib/context.js'
import { getAdminCredential } from '../lib/duplicateCleanup.js'
import { remintServiceKey } from '../lib/serviceCredential.js'
import * as audioTextTool from '../lib/audioTextTool.js'
import { audioTextState } from '../lib/audioTextState.js'
import * as readAlongTool from '../lib/readAlongTool.js'
import { readAlongState } from '../lib/readAlongState.js'
import { audioTextLive } from '../jobs/audioText.js'
import { readAlongLive } from '../jobs/readAlongSync.js'
import { cancelJob, isJobRunning, latestJobError, runJob } from '../jobs/runner.js'

// `id` is also the id of the plugin's job.
const PLUGINS = [
  { id: 'read-along', tool: readAlongTool, state: readAlongState, live: readAlongLive },
  { id: 'audio-text', tool: audioTextTool, state: audioTextState, live: audioTextLive },
]
const PREFIX = '/hs/plugins'
const STOP_WAIT_MS = 15 * 1000
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

async function stopJob(id) {
  await cancelJob(id)
  const until = Date.now() + STOP_WAIT_MS
  while (isJobRunning(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
  return !isJobRunning(id)
}

async function status({ id, tool, state, live }) {
  const { enabled, books } = await state.get()
  const all = Object.entries(books)
  const running = isJobRunning(id)
  return {
    id,
    enabled,
    unsupported: tool.unsupportedReason(),
    downloadBytes: tool.downloadSize(),
    toolVersion: tool.TOOL_VERSION,
    models: tool.modelCredits(),
    running,
    progress: live(),
    error: enabled && !running ? await latestJobError(id) : null,
    ready: all.filter(([, b]) => b.status === 'ready').length,
    failed: all
      .filter(([, b]) => b.status === 'failed')
      .map(([bookId, b]) => ({ id: bookId, title: b.title, reason: b.reason })),
  }
}

async function bookStatus(itemId) {
  const { enabled, books } = await audioTextState.get()
  const progress = audioTextLive()
  const working = progress?.id === itemId
  return {
    enabled,
    status: working ? 'working' : (books[itemId]?.status ?? null),
    reason: books[itemId]?.reason ?? null,
    percent: working ? (progress.percent ?? null) : null,
  }
}

async function act(plugin, action, ctx) {
  const { id, tool, state } = plugin
  if (action === 'add') {
    const why = tool.unsupportedReason()
    if (why) return [409, { error: why }]
    // The work goes on for hours after this request, so it needs access of its
    // own. A server that has none yet gets a key for the admin who clicked.
    if (!(await getAdminCredential()) && !(await remintServiceKey(ctx.absToken))) {
      return [502, { error: 'no_library_access' }]
    }
    await state.setEnabled(true)
    await runJob(id)
  } else if (action === 'retry') {
    if (!(await state.get()).enabled) return [409, { error: 'not_added' }]
    await state.clearFailures()
    await runJob(id)
  } else if (action === 'remove') {
    await state.setEnabled(false)
    if (!(await stopJob(id))) return [503, { error: 'still_stopping' }]
    await tool.removeTool()
  } else {
    return [404, { error: 'not_found' }]
  }
  return [200, await status(plugin)]
}

export async function handlePlugins(req, res, url, ctx) {
  const p = url.pathname
  if (p !== PREFIX && !p.startsWith(`${PREFIX}/`)) return false
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)
  if (!isAdmin(ctx)) return (json(res, 403, { error: 'forbidden' }), true)
  if (req.method !== 'GET' && req.method !== 'POST') {
    return (json(res, 405, { error: 'method_not_allowed' }), true)
  }

  if (p === PREFIX && req.method === 'GET') {
    return (json(res, 200, { plugins: await Promise.all(PLUGINS.map(status)) }), true)
  }

  const [id, action, itemId, extra] = p.slice(PREFIX.length + 1).split('/')
  if (id === 'audio-text' && action === 'books' && !extra && ITEM_ID_RE.test(itemId ?? '')) {
    if (req.method === 'POST') {
      const { enabled, books } = await audioTextState.get()
      if (!enabled) return (json(res, 409, { error: 'not_added' }), true)
      if (audioTextLive()?.id !== itemId) {
        await audioTextState.setBook(itemId, {
          status: 'asked',
          title: books[itemId]?.title ?? '',
          askedAt: Date.now(),
        })
        // Already running: it looks for asked books after each one it finishes.
        if (!isJobRunning(id)) await runJob(id)
      }
    }
    return (json(res, 200, await bookStatus(itemId)), true)
  }

  const plugin = PLUGINS.find((x) => x.id === id)
  if (!plugin || itemId !== undefined || req.method !== 'POST') {
    return (json(res, 404, { error: 'not_found' }), true)
  }
  const [code, body] = await act(plugin, action, ctx)
  return (json(res, code, body), true)
}
