// Adding Read+Listen to this server (admin only). One call does everything: it
// makes sure HearthShelf can read the library, downloads the program, and starts
// on the books.
//
//   GET  /hs/readalong-setup         -> { state, progress, books }
//   POST /hs/readalong-setup/add     -> turn on and start
//   POST /hs/readalong-setup/retry   -> try the books that failed again
//   POST /hs/readalong-setup/remove  -> stop and delete the program. Finished
//                                       books keep their timings.

import { json } from '../lib/http.js'
import { isAdmin } from '../lib/context.js'
import { getAdminCredential } from '../lib/duplicateCleanup.js'
import { remintServiceKey } from '../lib/serviceCredential.js'
import {
  downloadSize,
  isInstalled,
  modelCredits,
  removeTool,
  TOOL_VERSION,
  unsupportedReason,
} from '../lib/readAlongTool.js'
import { clearFailures, getReadAlongState, setReadAlongEnabled } from '../lib/readAlongState.js'
import { readAlongLive } from '../jobs/readAlongSync.js'
import { cancelJob, isJobRunning, latestJobError, runJob } from '../jobs/runner.js'

const JOB_ID = 'read-along'
const PREFIX = '/hs/readalong-setup'
const STOP_WAIT_MS = 15 * 1000

async function stopJob() {
  await cancelJob(JOB_ID)
  const until = Date.now() + STOP_WAIT_MS
  while (isJobRunning(JOB_ID) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
  return !isJobRunning(JOB_ID)
}

async function status() {
  const { enabled, books } = await getReadAlongState()
  const all = Object.entries(books)
  return {
    enabled,
    installed: isInstalled(),
    unsupported: unsupportedReason(),
    downloadBytes: downloadSize(),
    toolVersion: TOOL_VERSION,
    models: modelCredits(),
    running: isJobRunning(JOB_ID),
    progress: readAlongLive(),
    error: enabled && !isJobRunning(JOB_ID) ? await latestJobError(JOB_ID) : null,
    ready: all.filter(([, b]) => b.status === 'ready').length,
    failed: all
      .filter(([, b]) => b.status === 'failed')
      .map(([id, b]) => ({ id, title: b.title, reason: b.reason })),
  }
}

export async function handleReadAlongSetup(req, res, url, ctx) {
  const p = url.pathname
  if (p !== PREFIX && !p.startsWith(`${PREFIX}/`)) return false
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)
  if (!isAdmin(ctx)) return (json(res, 403, { error: 'forbidden' }), true)

  const action = p.slice(PREFIX.length + 1)
  if (action === '' && req.method === 'GET') return (json(res, 200, await status()), true)
  if (req.method !== 'POST') return (json(res, 405, { error: 'method_not_allowed' }), true)

  if (action === 'add') {
    const why = unsupportedReason()
    if (why) return (json(res, 409, { error: why }), true)
    // The work goes on for hours after this request, so it needs access of its
    // own. A server that has none yet gets a key for the admin who clicked.
    if (!(await getAdminCredential()) && !(await remintServiceKey(ctx.absToken))) {
      return (json(res, 502, { error: 'no_library_access' }), true)
    }
    await setReadAlongEnabled(true)
    await runJob(JOB_ID)
  } else if (action === 'retry') {
    if (!(await getReadAlongState()).enabled) return (json(res, 409, { error: 'not_added' }), true)
    await clearFailures()
    await runJob(JOB_ID)
  } else if (action === 'remove') {
    await setReadAlongEnabled(false)
    if (!(await stopJob())) return (json(res, 503, { error: 'still_stopping' }), true)
    await removeTool()
  } else {
    return (json(res, 404, { error: 'not_found' }), true)
  }
  return (json(res, 200, await status()), true)
}
