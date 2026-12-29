// The Read with audio job: for every book that has both an EPUB and audio, work out
// which sentence is spoken when (lib/readAlongTool.js does the listening) and
// save the timings the readers use (lib/readAlongStore.js).
//
// Does nothing until an admin adds the plugin. The first run downloads the
// program. Books are done one at a time, those someone is in the middle of
// first, and each is saved as it finishes, so a restart only loses the book it
// was working on.

import fs from 'node:fs/promises'
import path from 'node:path'
import { getAdminCredential } from '../lib/duplicateCleanup.js'
import { getInProgressItemIds } from '../lib/absdb.js'
import { convertTimings, epubLanguage } from '../lib/readAlongConvert.js'
import {
  readAlongSource,
  loadReadAlong,
  saveReadAlong,
  sourceMatches,
} from '../lib/readAlongStore.js'
import { readAlongState } from '../lib/readAlongState.js'
import {
  ABS_URL,
  absGet,
  BookError,
  ensureSpace,
  gatherAudio,
  isServerProblem,
  listAudiobooks,
  MAX_ATTEMPTS,
} from '../lib/pluginBooks.js'
import { downloadTo } from '../lib/pluginTool.js'
import {
  installTool,
  isInstalled,
  modelArgs,
  modelFor,
  runTool,
  toolDir,
} from '../lib/readAlongTool.js'

// Below this share of sentences heard, the ebook is not the text being read
// (abridged, another edition, another language). A wrong pair scores about 0; an
// old illustrated edition full of captions the narrator skips still scored 0.8.
const MIN_MATCHED = 0.5
// The working files take about 11 MB per hour of audio; keep well clear of full.
const WORK_BYTES_PER_HOUR = 20 * 1024 * 1024

// What the admin page shows while a run is going. Null between runs.
let live = null
export const readAlongLive = () => live

/** Should this book be worked on, given what happened last time? */
export function needsWork(candidate, prev) {
  if (!prev) return true
  // Any edit to the item may have replaced a file; processBook looks closer.
  if (prev.updatedAt !== candidate.updatedAt) return true
  return prev.status === 'failed' && prev.retry === true && prev.attempts < MAX_ATTEMPTS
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
    if (signal.aborted || isServerProblem(err)) throw err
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
  const state = await readAlongState.get()
  if (!state.enabled) return 'Read with audio has not been added'
  try {
    if (!isInstalled()) {
      logger.info('Downloading what Read with audio needs')
      live = { phase: 'downloading', percent: 0 }
      await installTool({
        signal,
        onProgress: (done, total) => (live.percent = Math.floor((done / total) * 100)),
      })
    }

    live = { phase: 'checking' }
    const token = await getAdminCredential()
    if (!token) throw new Error('HearthShelf has no working admin access to AudiobookShelf')
    const candidates = (await listAudiobooks(token, signal)).filter((b) => b.ebookFormat === 'epub')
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
        if (signal.aborted || isServerProblem(err)) throw err
        logger.warn(`${candidate.title}: ${err.message}`)
        return undefined // could not even look at it; leave it for the next run
      })
      if (result === undefined) continue
      await readAlongState.setBook(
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
