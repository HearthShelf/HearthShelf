// The Read+Listen job: for every book that has both an EPUB and audio, work out
// which sentence is spoken when (lib/readAlongTool.js does the listening) and
// save the timings the readers use (lib/readAlongStore.js).
//
// Does nothing until an admin adds Read+Listen. The first run downloads the
// program. Books are done one at a time, those someone is in the middle of
// first, and each is saved as it finishes, so a restart only loses the book it
// was working on.

import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { getAdminCredential } from '../lib/duplicateCleanup.js'
import { getInProgressItemIds } from '../lib/absdb.js'
import { includedAudioFiles } from '../lib/partPlan.js'
import { convertTimings, epubLanguage } from '../lib/readAlongConvert.js'
import {
  readAlongSource,
  loadReadAlong,
  saveReadAlong,
  sourceMatches,
} from '../lib/readAlongStore.js'
import { getReadAlongState, setBookState } from '../lib/readAlongState.js'
import {
  downloadTo,
  installTool,
  isInstalled,
  modelArgs,
  modelFor,
  runTool,
  toolDir,
} from '../lib/readAlongTool.js'

const ABS_URL = (process.env.ABS_SERVER_URL || 'http://127.0.0.1:13378').replace(/\/$/, '')
const PAGE_SIZE = 500
// A book that fails for a passing reason (network, a crash) is tried this often.
const MAX_ATTEMPTS = 3
// Below this share of sentences heard, the ebook is not the text being read
// (abridged, another edition, another language). A wrong pair scores about 0; an
// old illustrated edition full of captions the narrator skips still scored 0.8.
const MIN_MATCHED = 0.5
// The working files take about 11 MB per hour of audio; keep well clear of full.
const WORK_BYTES_PER_HOUR = 20 * 1024 * 1024
const SPARE_BYTES = 500 * 1024 * 1024

// What the admin page shows while a run is going. Null between runs.
let live = null
export const readAlongLive = () => live

class BookError extends Error {
  constructor(reason, message) {
    super(message)
    this.reason = reason
  }
}

async function absGet(token, urlPath, signal) {
  const res = await fetch(`${ABS_URL}${urlPath}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })
  if (!res.ok) throw new Error(`AudiobookShelf answered ${res.status}`)
  return res.json()
}

/** Every book with an EPUB and audio: [{ id, title, updatedAt }]. */
async function listCandidates(token, signal) {
  const { libraries = [] } = await absGet(token, '/api/libraries', signal)
  const out = []
  for (const lib of libraries) {
    if (lib.mediaType !== 'book') continue
    for (let page = 0; ; page++) {
      const { results = [] } = await absGet(
        token,
        `/api/libraries/${encodeURIComponent(lib.id)}/items?minified=1&limit=${PAGE_SIZE}&page=${page}`,
        signal,
      )
      for (const it of results) {
        const m = it.media ?? {}
        if (String(m.ebookFormat).toLowerCase() !== 'epub' || !(m.duration > 0)) continue
        out.push({
          id: String(it.id),
          title: String(m.metadata?.title || 'Untitled'),
          updatedAt: Number(it.updatedAt) || 0,
        })
      }
      if (results.length < PAGE_SIZE) break
    }
  }
  return out
}

/** Should this book be worked on, given what happened last time? */
export function needsWork(candidate, prev) {
  if (!prev) return true
  // Any edit to the item may have replaced a file; processBook looks closer.
  if (prev.updatedAt !== candidate.updatedAt) return true
  return prev.status === 'failed' && prev.retry === true && prev.attempts < MAX_ATTEMPTS
}

async function ensureSpace(dir, bytes) {
  const s = await fs.statfs(dir)
  if (s.bavail * s.bsize < bytes + SPARE_BYTES) {
    throw new BookError('disk_full', 'There is not enough free disk space')
  }
}

/** Put the book's audio in `dir`, in playing order. Files this server can see
 *  are linked; otherwise they are copied from AudiobookShelf. */
async function gatherAudio({ item, dir, token, signal }) {
  const files = includedAudioFiles(item).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
  const durations = files.map((f) => Number(f.duration))
  if (!files.length || durations.some((d) => !(d > 0))) {
    throw new BookError('audio', 'The audio files have no known length')
  }
  await fs.mkdir(dir, { recursive: true })
  const tracks = []
  let startSec = 0
  for (const [i, f] of files.entries()) {
    const name = String(i + 1).padStart(4, '0')
    const ext = /^\.[a-z0-9]{1,5}$/i.test(f.metadata?.ext ?? '') ? f.metadata.ext : '.m4b'
    const dest = path.join(dir, name + ext)
    const size = Number(f.metadata?.size) || 0
    const local = String(f.metadata?.path ?? '')
    let linked = false
    if (
      path.isAbsolute(local) &&
      fsSync.statSync(local, { throwIfNoEntry: false })?.size === size
    ) {
      linked = await fs
        .access(local, fsSync.constants.R_OK)
        .then(() => fs.symlink(local, dest))
        .then(
          () => true,
          () => false,
        )
    }
    if (!linked) {
      await ensureSpace(dir, size)
      await downloadTo(
        `${ABS_URL}/api/items/${encodeURIComponent(item.id)}/file/${encodeURIComponent(f.ino)}`,
        dest,
        { headers: { Authorization: `Bearer ${token}` }, signal },
      )
    }
    tracks.push({ name, startSec })
    startSec += durations[i]
  }
  return tracks
}

async function processBook({ candidate, prev, token, signal, step }) {
  const item = await absGet(
    token,
    `/api/items/${encodeURIComponent(candidate.id)}?expanded=1`,
    signal,
  )
  const source = readAlongSource(item)
  if (!source) return null

  // Edited, but the files are the ones we already did.
  if (prev && sourceMatches(prev.source, source)) {
    if (prev.status === 'failed' && !prev.retry) return prev
    if (prev.status === 'ready' && (await loadReadAlong(candidate.id))) return prev
  }

  const work = path.join(toolDir(), 'work')
  await fs.rm(work, { recursive: true, force: true })
  await fs.mkdir(work, { recursive: true })
  try {
    await ensureSpace(work, (source.durationSec / 3600) * WORK_BYTES_PER_HOUR)
    const at = (name) => path.join(work, name)
    const tool = (args, onPercent) => runTool(args, { scratch: work, signal, onPercent })

    step('preparing')
    await downloadTo(
      `${ABS_URL}/api/items/${encodeURIComponent(candidate.id)}/ebook`,
      at('book.epub'),
      { headers: { Authorization: `Bearer ${token}` }, signal },
    )
    const language = String(item.media.metadata?.language || epubLanguage(at('book.epub')) || 'en')
    const model = modelFor(language)
    if (!model) {
      throw new BookError('language', `The book's language is set to ${language}`)
    }
    // Before the hour of listening, so a broken or locked ebook fails at once.
    await tool(['markup', '--autoupgrade', at('book.epub'), at('marked.epub')]).catch((err) => {
      if (signal.aborted) throw err
      throw new BookError('ebook', err.message)
    })
    const tracks = await gatherAudio({ item, dir: at('audio'), token, signal })

    step('listening', 0)
    await tool(
      // prettier-ignore
      ['emit', ...modelArgs(model), '--device', 'cpu',
        at('audio'), at('emissions')],
      (pct) => step('listening', pct),
    )

    step('matching')
    await tool([
      // prettier-ignore
      'align',
      '--audiobook',
      at('audio'),
      '--epub',
      at('marked.epub'),
      '--emissions',
      at('emissions'),
      '--out-format',
      'gnp',
      '--output',
      at('out.gnp'),
    ])
    const { timings, matched, total } = convertTimings({
      originalEpub: at('book.epub'),
      markedEpub: at('marked.epub'),
      packageFile: at('out.gnp'),
      tracks,
      durationSec: source.durationSec,
    })
    if (!total || matched / total < MIN_MATCHED) {
      throw new BookError(
        'no_match',
        `Only ${matched} of ${total} sentences were found in the recording`,
      )
    }
    if (!timings.docs.length) {
      throw new BookError('ebook', 'The sentences could not be placed in the ebook')
    }
    await saveReadAlong(candidate.id, source, timings)
    return { status: 'ready', source, matched, total }
  } catch (err) {
    if (signal.aborted || err.reason === 'disk_full' || err.code === 'ENOSPC') throw err
    const reason = err.reason ?? 'error'
    return {
      status: 'failed',
      source,
      reason,
      detail: String(err.message).slice(0, 600),
      retry: reason === 'error',
      attempts: sourceMatches(prev?.source, source) ? (prev.attempts ?? 0) + 1 : 1,
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

export async function runReadAlongSync(logger, signal = new AbortController().signal) {
  const state = await getReadAlongState()
  if (!state.enabled) return 'Read+Listen has not been added'
  try {
    if (!isInstalled()) {
      logger.info('Downloading what Read+Listen needs')
      live = { phase: 'downloading', percent: 0 }
      await installTool({
        signal,
        onProgress: (done, total) => (live.percent = Math.floor((done / total) * 100)),
      })
    }

    live = { phase: 'checking' }
    const token = await getAdminCredential()
    if (!token) throw new Error('HearthShelf has no working admin access to AudiobookShelf')
    const candidates = await listCandidates(token, signal)
    const reading = new Set(await getInProgressItemIds())
    const queue = candidates
      .filter((c) => needsWork(c, state.books[c.id]))
      .sort((a, b) => reading.has(b.id) - reading.has(a.id))
    logger.info(`${candidates.length} books have an ebook and audio, ${queue.length} to do`)

    let ready = 0
    let failed = 0
    for (const [i, candidate] of queue.entries()) {
      signal.throwIfAborted()
      logger.progress(i, queue.length)
      const prev = state.books[candidate.id]
      const startedAt = Date.now()
      const result = await processBook({
        candidate,
        prev,
        token,
        signal,
        step: (name, percent = null) => {
          live = {
            phase: 'syncing',
            title: candidate.title,
            step: name,
            percent,
            left: queue.length - i,
          }
        },
      }).catch((err) => {
        if (signal.aborted || err.reason === 'disk_full' || err.code === 'ENOSPC') throw err
        logger.warn(`${candidate.title}: ${err.message}`)
        return undefined // could not even look at it; leave it for the next run
      })
      if (result === undefined) continue
      await setBookState(
        candidate.id,
        result && { ...result, title: candidate.title, updatedAt: candidate.updatedAt },
      )
      if (!result || result === prev) continue
      const minutes = ((Date.now() - startedAt) / 60000).toFixed(1)
      if (result.status === 'ready') {
        ready++
        logger.info(
          `${candidate.title}: ready, ${result.matched} of ${result.total} sentences heard (${minutes} min)`,
        )
      } else {
        failed++
        logger.warn(`${candidate.title}: ${result.detail}`)
      }
    }
    logger.progress(queue.length, queue.length)
    return `${ready} book(s) ready, ${failed} could not be matched`
  } finally {
    live = null
  }
}
