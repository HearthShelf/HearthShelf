// The Audio to text job: write an ebook for an audiobook that has none, by
// listening to it, and save it next to the audio.
//
// Takes far longer than Read with audio (about an hour for a ten hour book on a good
// server), so the admin decides which books, when, and how many at once
// (lib/audioTextState.js). What is worked on is decided again every few seconds:
// when the hours are over, a setting changes or someone asks for a book, the ones
// that no longer have a turn stop, keep what they have, and go on from there later.

import fs from 'node:fs/promises'
import path from 'node:path'
import { minutesUntilOpen } from '@hearthshelf/core'
import { audioTextState, settingsOf, stopConvertAll } from '../lib/audioTextState.js'
import { pieces } from '../lib/audioTextAudio.js'
import { cardFailed, chooseDevice, forgetCardFailure, graphicsCard } from '../lib/audioTextCard.js'
import { addEbook } from '../lib/audioTextLibrary.js'
import { audioKey, dropPartial, loadPartial, savePartial } from '../lib/audioTextPartial.js'
import { canConvert, pickBooks, pickNow } from '../lib/audioTextPick.js'
import { replaceOurs, sha256 } from '../lib/audioTextReplace.js'
import {
  downloadSize,
  installTool,
  isInstalled,
  maxAtOnce,
  toolDir,
  transcribe,
  understands,
} from '../lib/audioTextTool.js'
import { buildEpub, looksEnglish, sections, wordsFrom } from '../lib/audioTextWrite.js'
import { getAdminCredential } from '../lib/duplicateCleanup.js'
import {
  absGet,
  assertAbsAnswers,
  BookError,
  ensureSpace,
  gatherAudio,
  isServerProblem,
  lastLook,
  LIBRARY_MS,
  lookAtLibrary,
  totals,
} from '../lib/pluginBooks.js'
import { clockNow, startIn } from '../lib/pluginState.js'
import { readAlongState } from '../lib/readAlongState.js'

const DECIDE_EVERY_MS = 5000
// Pieces handed over at a time, about an hour and a half of audio. The program can
// take half a minute to start; more pieces at once would only need more disk. A
// graphics card is done with that many in under a minute, so it gets more.
const BATCH = { cpu: 240, gpu: 720 }
// The first is small, so the wait before it starts is short.
const FIRST_BATCH = 120
const batchBytes = (device) => 2 * BATCH[device] * 30 * 32000 // one being cut, one worked on
const SAVE_EVERY_MS = 60 * 1000
// A book with fewer words than this per hour is music or silence, not reading.
const MIN_WORDS_PER_HOUR = 1500
// Timing shorter than this says more about starting up than about the server.
const MIN_TIMED_MS = 3 * 60 * 1000

const PAUSED = Symbol('paused')
const workRoot = () => path.join(toolDir(), 'work')

// --- what the admin page shows ----------------------------------------------

let phase = null // null between runs, else 'downloading' | 'checking' | 'syncing'
let downloaded = 0
let left = 0
let using = null // 'cpu' | 'gpu', what the books under way are done with
const active = new Map() // book id -> { book, step, percent, controller, promise }

export function audioTextLive() {
  if (!phase) return null
  if (phase === 'downloading') return { phase, percent: downloaded }
  const books = [...active.values()].map(({ book, step, percent }) => ({
    id: book.id,
    title: book.title,
    step,
    percent,
  }))
  if (!books.length) return { phase: 'checking' }
  return { phase: 'syncing', ...books[0], left, books }
}

/** Everything about this plugin the shared status does not cover. */
export async function audioTextDetails() {
  const state = await audioTextState.get()
  const library = state.enabled ? lastLook() : null
  const waiting = library && pickBooks(library.audiobooks, state, library.recent)
  const settings = settingsOf(state)
  const card = await graphicsCard(onCard())
  const device = chooseDevice(settings.device, card)
  return {
    settings,
    device,
    card,
    downloadBytes: downloadSize(device),
    maxAtOnce: atMost(device),
    convertingAll: !!state.data.convertAllAt,
    waiting: waiting && totals(waiting),
    possible:
      library &&
      totals(
        library.audiobooks.filter((b) => canConvert(b) && state.books[b.id]?.status !== 'ready'),
      ),
    speed: state.data[SPEED[device]] ?? null,
    serverTime: clockNow(),
  }
}

// The two are timed apart.
const SPEED = { cpu: 'speed', gpu: 'cardSpeed' }
const onCard = () => using === 'gpu' && active.size > 0
/** A second book on the card would need its memory twice and finish no sooner. */
const atMost = (device) => (device === 'gpu' ? 1 : maxAtOnce())

const named = ({ id, title }) => ({ id, title })
const underWay = () => [...active.values()].map(({ book }) => named(book))

// --- one book -----------------------------------------------------------------

async function listen({
  device,
  tracks,
  work,
  key,
  book,
  signal,
  share,
  onStart,
  onProgress,
  onRestart,
}) {
  const dir = path.join(work, 'pieces')
  await fs.mkdir(dir, { recursive: true })
  const at = (await loadPartial(book.id, key)) ?? { words: [], track: 0, bytes: 0, sec: 0 }
  onProgress(at.sec, 0)
  onStart(at.sec)
  let savedAt = Date.now()
  let saving = Promise.resolve()
  const save = () => (saving = saving.then(() => savePartial(book.id, key, at)).catch(() => {}))
  let batch = []
  let working = Promise.resolve()
  const stopped = new AbortController()
  let size = FIRST_BATCH

  const hear = async (batch) => {
    if (!batch.length) return
    try {
      await transcribe(
        batch.map((p) => p.file),
        {
          device,
          scratch: work,
          signal: AbortSignal.any([signal, stopped.signal]),
          share: share(),
          onRestart,
          onResult: (i, result) => {
            const piece = batch[i]
            at.words.push(...wordsFrom(result, piece.at))
            onProgress(piece.end, piece.end - at.sec)
            Object.assign(at, { track: piece.track, bytes: piece.bytes, sec: piece.end })
            if (Date.now() - savedAt > SAVE_EVERY_MS) {
              savedAt = Date.now()
              void save()
            }
          },
        },
      )
    } finally {
      await save()
    }
    await Promise.all(batch.map((p) => fs.rm(p.file, { force: true })))
    if (!looksEnglish(at.words)) {
      throw new BookError('language', 'The recording does not sound like English')
    }
  }

  /** Hand over what has been cut. It is worked on while the next is being cut. */
  const flush = async () => {
    await working
    working = hear(batch)
    working.catch(() => {}) // seen by whoever waits for it next
    batch = []
    size = BATCH[device]
  }

  const { track: firstTrack, bytes: firstBytes } = at
  try {
    for (const [i, track] of tracks.entries()) {
      if (i < firstTrack) continue
      const fromBytes = i === firstTrack ? firstBytes : 0
      for await (const p of pieces(track.file, dir, track.name, {
        signal,
        fromBytes,
        pad: device === 'gpu',
      })) {
        batch.push({
          file: p.file,
          at: track.startSec + p.startSec,
          end: track.startSec + p.endSec,
          track: i,
          bytes: p.endBytes,
        })
        if (batch.length >= size) await flush()
      }
    }
    await flush()
    await working
    return at.words
  } catch (err) {
    // The audio could not be cut: do not leave the program running.
    stopped.abort()
    await working.catch(() => {})
    throw err
  }
}

const readItem = (id, token, signal) =>
  absGet(token, `/api/items/${encodeURIComponent(id)}?expanded=1`, signal)

async function processBook({
  book,
  device,
  token,
  signal,
  share,
  step,
  onStart,
  onAudio,
  onRestart,
}) {
  const item = await readItem(book.id, token, signal)
  if (item.media?.ebookFile) return null
  if (item.isFile) {
    throw new BookError('loose_file', 'The audiobook is a single file without a folder of its own')
  }
  const meta = item.media.metadata ?? {}
  if (meta.language && !understands(String(meta.language))) {
    throw new BookError('language', `The book's language is set to ${meta.language}`)
  }
  const work = path.join(workRoot(), book.id)
  await fs.rm(work, { recursive: true, force: true })
  await fs.mkdir(work, { recursive: true })
  try {
    step('preparing')
    await ensureSpace(work, batchBytes(device))
    const tracks = await gatherAudio({ item, dir: path.join(work, 'audio'), token, signal })
    const durationSec = Number(item.media.duration)
    const words = await listen({
      device,
      tracks,
      work,
      key: audioKey(item),
      book,
      signal,
      share,
      onStart: (sec) => onStart(Math.floor((sec / durationSec) * 100)),
      onProgress: (sec, added) => {
        step('listening', Math.min(99, Math.floor((sec / durationSec) * 100)))
        onAudio(added)
      },
      onRestart,
    })
    if (words.length < (durationSec / 3600) * MIN_WORDS_PER_HOUR) {
      throw new BookError('no_speech', `Only ${words.length} words were heard`)
    }
    step('saving')
    // Hours may have passed. A real ebook that arrived meanwhile wins.
    if ((await readItem(book.id, token, signal)).media?.ebookFile) return null
    const epub = buildEpub({
      id: item.id,
      title: meta.title || book.title,
      author: meta.authorName || '',
      sections: sections(words, item.media.chapters, durationSec),
    })
    await addEbook(item, epub, { token, signal })
    return { words: words.length, sha256: sha256(epub) }
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

// --- the run --------------------------------------------------------------------

let wake = () => {}
/** Decide again now: a setting changed or a book was asked for. */
export const wakeAudioText = () => wake()
/** The admin picked what does the work: a card that failed gets another chance. */
export const deviceChanged = forgetCardFailure

/** Swap ours for the real EPUB wherever one has turned up. Returns how many. */
async function replaceWhereReal({ audiobooks, token, signal, logger }) {
  const { books } = await audioTextState.get()
  let swapped = 0
  for (const b of audiobooks) {
    const prev = books[b.id]
    // The item changes whenever a file is added to its folder.
    if (prev?.status !== 'ready' || prev.checkedAt === b.updatedAt) continue
    signal.throwIfAborted()
    try {
      const result = await replaceOurs(b.id, { token, signal, writtenSha: prev.sha256 })
      if (result) {
        swapped++
        await audioTextState.note({ ...named(b), what: 'replaced' })
        logger.info(
          result === 'replaced'
            ? `${b.title}: the real ebook is here, so ours was deleted`
            : `${b.title}: the real ebook is used now. Ours was edited, so it was kept`,
        )
      }
      await audioTextState.setBook(
        b.id,
        result === 'replaced' ? null : { ...prev, checkedAt: b.updatedAt },
      )
    } catch (err) {
      if (signal.aborted) throw err
      logger.warn(`${b.title}: could not check for a real ebook (${err.message})`)
    }
  }
  return swapped
}

export async function runAudioText(logger, signal = new AbortController().signal) {
  if (!(await audioTextState.get()).enabled) return 'Audio to text has not been added'
  let ready = 0
  let failed = 0
  let swapped = 0
  let stopWith = null // a problem with the server that ends the run
  const tried = new Set()
  let memoryLimit = Infinity
  let timed = { audioSec: 0, ms: 0, since: 0 }

  const start = (book, token) => {
    const controller = new AbortController()
    const entry = { book, step: 'preparing', percent: null, controller }
    const startedAt = Date.now()
    active.set(book.id, entry)
    void audioTextState.setUnderWay(underWay())
    timed.since ||= startedAt
    entry.promise = processBook({
      book,
      device: using,
      token,
      signal: AbortSignal.any([signal, controller.signal]),
      share: () => active.size,
      step: (name, percent = null) => Object.assign(entry, { step: name, percent }),
      onStart: (percent) =>
        logger.info(`${book.title}: ${percent ? `going on from ${percent}%` : 'started'}`),
      onAudio: (sec) => (timed.audioSec += sec),
      onRestart: () =>
        logger.warn(
          `${book.title}: the program crashed at ${entry.percent ?? 0}%, starting it again`,
        ),
    })
      .then(async (done) => {
        await dropPartial(book.id)
        // Null: it got an ebook some other way in the meantime.
        await audioTextState.setBook(
          book.id,
          done && { status: 'ready', title: book.title, sha256: done.sha256 },
        )
        if (!done) return
        ready++
        const spent = (Date.now() - startedAt) / 60000
        const minutes = spent.toFixed(1)
        await audioTextState.note({ ...named(book), what: 'ready', minutes: spent })
        logger.info(`${book.title}: ${done.words} words written (${minutes} min)`)
      })
      .catch(async (err) => {
        if (signal.aborted || controller.signal.aborted) return
        if (err.code === 'memory' && active.size > 1) {
          // Not enough for one more next to the others. It waits for a place.
          memoryLimit = active.size - 1
          logger.warn(`Short of memory: doing ${memoryLimit} at once`)
          return
        }
        if (err.code === 'card') {
          cardFailed()
          if (settingsOf(await audioTextState.get()).device === 'auto') {
            // It keeps what it has, and the processor goes on from there.
            logger.warn(`${err.message}. Using the processor for now`)
            return
          }
        }
        const reason = err.reason ?? 'error'
        if (reason === 'error' && !isServerProblem(err)) await assertAbsAnswers(token, signal)
        if (isServerProblem(err)) throw err
        failed++
        tried.add(book.id)
        const detail = String(err.message).slice(0, 600)
        logger.warn(`${book.title}: ${detail}`)
        await audioTextState.note({ ...named(book), what: 'failed', reason })
        const { books } = await audioTextState.get()
        await audioTextState.setBook(book.id, {
          status: 'failed',
          title: book.title,
          reason,
          detail,
          retry: reason === 'error',
          attempts: (books[book.id]?.attempts ?? 0) + 1,
        })
      })
      .catch((err) => (stopWith ??= err))
      .finally(() => {
        active.delete(book.id)
        void audioTextState.setUnderWay(underWay())
        if (!active.size) {
          timed.ms += Date.now() - timed.since
          timed.since = 0
        }
        wake()
      })
  }

  const saveSpeed = async () => {
    const ms = timed.ms + (timed.since ? Date.now() - timed.since : 0)
    if (ms < MIN_TIMED_MS || !timed.audioSec) return
    await audioTextState.setData({
      [SPEED[using]]: Math.round((timed.audioSec * 10000) / ms) / 10,
    })
  }

  const pauseAll = async () => {
    for (const { controller } of active.values()) controller.abort(PAUSED)
    await Promise.allSettled([...active.values()].map((e) => e.promise))
  }

  /** Get ready to work with `device`. False when that came to nothing and what to use has
   *  to be decided again. */
  const switchTo = async (device, setting) => {
    if (device !== using) {
      await pauseAll()
      if (using) await saveSpeed()
      timed = { audioSec: 0, ms: 0, since: 0 }
      using = device
      logger.info(`Using the ${device === 'gpu' ? 'graphics card' : 'processor'}`)
    }
    if (isInstalled(device)) return true
    logger.info('Downloading what Audio to text needs')
    phase = 'downloading'
    downloaded = 0
    // Picking something else stops the download.
    const changed = new AbortController()
    wake = async () => {
      if (settingsOf(await audioTextState.get()).device !== setting) changed.abort()
    }
    try {
      await installTool(device, {
        signal: AbortSignal.any([signal, changed.signal]),
        onProgress: (done, total) => (downloaded = Math.floor((done / total) * 100)),
      })
      return true
    } catch (err) {
      if (signal.aborted) throw err
      if (changed.signal.aborted) return false
      if (device !== 'gpu' || setting !== 'auto') throw err
      cardFailed()
      logger.warn(`Could not set up the graphics card: ${err.message}`)
      return false
    } finally {
      wake = () => {}
      phase = 'checking'
    }
  }

  try {
    phase = 'checking'
    using = null
    await fs.rm(workRoot(), { recursive: true, force: true })
    await audioTextState.noteInterrupted()
    let checkedAt = 0
    let library = null
    let token = null

    for (;;) {
      signal.throwIfAborted()
      if (stopWith) throw stopWith
      const state = await audioTextState.get()
      const settings = settingsOf(state)
      const card = await graphicsCard(onCard())
      const device = chooseDevice(settings.device, card)
      const cardMissing = device === 'gpu' && (!card || card.problem)
      if (!cardMissing && (device !== using || !isInstalled(device))) {
        if (!(await switchTo(device, settings.device))) continue
      }

      if (Date.now() - checkedAt > LIBRARY_MS) {
        token = await getAdminCredential()
        if (!token) throw new Error('HearthShelf has no working admin access to AudiobookShelf')
        library = await lookAtLibrary(token, signal)
        checkedAt = Date.now()
        memoryLimit = Infinity
        tried.clear()
        if (settings.replace) {
          swapped += await replaceWhereReal({
            audiobooks: library.audiobooks,
            token,
            signal,
            logger,
          })
        }
        await saveSpeed()
      }

      const queue = pickBooks(library.audiobooks, state, library.recent).filter(
        (b) => !tried.has(b.id),
      )
      left = queue.length
      logger.progress(ready + failed, ready + failed + queue.length)
      if (state.data.convertAllAt) {
        const some = queue.some((b) => !b.asked && b.addedAt <= state.data.convertAllAt)
        if (!some) await stopConvertAll()
      }

      const limit = Math.min(settings.atOnce, atMost(device), memoryLimit)
      const turn = pickNow(queue, settings, {
        clock: clockNow(),
        activeIds: new Set(active.keys()),
        limit,
      })
      if (cardMissing && turn.length) {
        const why = card ? `the ${card.name} cannot be used (${card.problem})` : 'none was found'
        throw Object.assign(new Error(`Waiting for the graphics card: ${why}`), { code: 'card' })
      }
      const ids = new Set(turn.map((b) => b.id))
      for (const [id, entry] of active) {
        if (!ids.has(id) && !entry.controller.signal.aborted) {
          logger.info(`${entry.book.title}: paused at ${entry.percent ?? 0}%`)
          entry.controller.abort(PAUSED)
          await audioTextState.note({
            ...named(entry.book),
            what: 'paused',
            percent: entry.percent ?? 0,
          })
        }
      }
      for (const book of turn) {
        if (active.size < limit && !active.has(book.id)) start(book, token)
      }
      if (!active.size) {
        startIn('audio-text', queue.length ? minutesUntilOpen(settings.hours, clockNow()) : 0)
        break
      }
      phase = 'syncing'
      let timer
      await new Promise((resolve) => {
        wake = resolve
        timer = setTimeout(resolve, DECIDE_EVERY_MS)
      })
      clearTimeout(timer)
    }
    if (stopWith) throw stopWith
    const summary = [`${ready} ebook(s) written, ${failed} could not be done`]
    if (swapped) summary.push(`${swapped} swapped for the real one`)
    if (left) summary.push(`${left} waiting for the set hours`)
    return summary.join(', ')
  } finally {
    await pauseAll()
    wake = () => {}
    phase = null
    if ((await audioTextState.get()).enabled) await saveSpeed()
    // The new ebooks are what Read with audio works on. Started after this job so
    // the two do not compete.
    if ((ready || swapped) && !signal.aborted && (await readAlongState.get()).enabled) {
      const { runJob } = await import('./runner.js')
      void runJob('read-along', { trigger: 'schedule' }).catch(() => {})
    }
  }
}
