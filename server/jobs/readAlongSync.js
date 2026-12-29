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
import { convertTimings, epubLanguage } from '../lib/readAlongConvert.js'
import {
  readAlongSource,
  loadReadAlong,
  saveReadAlong,
  sourceMatches,
} from '../lib/readAlongStore.js'
import { minutesUntilOpen, withinHours } from '@hearthshelf/core'
import { clockNow, isChosen, startIn } from '../lib/pluginState.js'
import { readAlongSettings, readAlongState } from '../lib/readAlongState.js'
import {
  ABS_URL,
  absGet,
  BookError,
  ensureSpace,
  gatherAudio,
  isServerProblem,
  lastLook,
  LIBRARY_MS,
  lookAtLibrary,
  MAX_ATTEMPTS,
  totals,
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

/**
 * The books to do, in order: ones being listened to first. A book that was done
 * before and has changed is kept up to date whatever the settings say.
 */
export function pickReadAlong({ audiobooks, recent }, { books, data }, settings) {
  const listening = new Set(recent)
  return audiobooks
    .filter(
      (b) =>
        b.ebookFormat === 'epub' &&
        (books[b.id]?.status === 'ready' || isChosen(b, settings, data, listening)) &&
        needsWork(b, books[b.id]),
    )
    .sort((a, b) => listening.has(b.id) - listening.has(a.id))
}

/** Everything about this plugin the shared status does not cover. */
export async function readAlongDetails() {
  const state = await readAlongState.get()
  const settings = readAlongSettings.of(state)
  const library = state.enabled ? lastLook() : null
  return {
    settings,
    waiting: library && totals(pickReadAlong(library, state, settings)),
    serverTime: clockNow(),
  }
}

async function processBook({ candidate, prev, token, signal, processor, step }) {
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
    const tool = (args, onPercent) => runTool(args, { scratch: work, signal, processor, onPercent })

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
  if (!(await readAlongState.get()).enabled) return 'Read with audio has not been added'
  let ready = 0
  let failed = 0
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
    await readAlongState.noteInterrupted()
    let token = null
    let library = null
    const tried = new Set()
    let done = 0
    // Decided again after every book, so changed settings count from the next one. A
    // book takes minutes: the one under way is finished when the hours are over.
    for (;;) {
      signal.throwIfAborted()
      if (!library || Date.now() - library.at > LIBRARY_MS) {
        token = await getAdminCredential()
        if (!token) throw new Error('HearthShelf has no working admin access to AudiobookShelf')
        library = await lookAtLibrary(token, signal)
      }
      const state = await readAlongState.get()
      const settings = readAlongSettings.of(state)
      const queue = pickReadAlong(library, state, settings).filter((b) => !tried.has(b.id))
      logger.progress(done, done + queue.length)
      const candidate = queue[0]
      const open = withinHours(settings.hours, clockNow())
      if (!candidate || !open) {
        startIn('read-along', candidate ? minutesUntilOpen(settings.hours, clockNow()) : 0)
        const waiting = candidate ? `, ${queue.length} waiting for the set hours` : ''
        return `${ready} book(s) ready, ${failed} could not be matched${waiting}`
      }

      tried.add(candidate.id)
      done++
      const prev = state.books[candidate.id]
      const startedAt = Date.now()
      const { id, title } = candidate
      await readAlongState.setUnderWay([{ id, title }])
      const result = await processBook({
        candidate,
        prev,
        token,
        signal,
        processor: settings.processor,
        step: (name, percent = null) => {
          live = {
            phase: 'syncing',
            title: candidate.title,
            step: name,
            percent,
            left: queue.length,
          }
        },
      }).catch((err) => {
        if (signal.aborted || isServerProblem(err)) throw err
        logger.warn(`${candidate.title}: ${err.message}`)
        return undefined // could not even look at it; leave it for the next run
      })
      await readAlongState.setUnderWay([])
      if (result === undefined) continue
      await readAlongState.setBook(
        candidate.id,
        result && { ...result, title: candidate.title, updatedAt: candidate.updatedAt },
      )
      if (!result || result === prev) continue
      const spent = (Date.now() - startedAt) / 60000
      const minutes = spent.toFixed(1)
      await readAlongState.note({
        id,
        title,
        what: result.status,
        minutes: spent,
        reason: result.reason,
      })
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
  } finally {
    live = null
    await readAlongState.setUnderWay([])
  }
}
