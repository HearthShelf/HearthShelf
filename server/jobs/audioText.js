// The Audio to text job: write an ebook for an audiobook that has none, by
// listening to it, and save it next to the audio.
//
// Takes far longer than Read with audio (about half an hour for a ten hour book on
// a fast computer), so it does not go through the whole library. It does the books
// an admin asks for, then books someone has been listening to lately.

import fs from 'node:fs/promises'
import path from 'node:path'
import { getInProgressItemIds } from '../lib/absdb.js'
import { audioTextState } from '../lib/audioTextState.js'
import { pieces } from '../lib/audioTextAudio.js'
import { addEbook } from '../lib/audioTextLibrary.js'
import { installTool, isInstalled, toolDir, transcribe, understands } from '../lib/audioTextTool.js'
import { buildEpub, looksEnglish, sections, wordsFrom } from '../lib/audioTextWrite.js'
import { getAdminCredential } from '../lib/duplicateCleanup.js'
import {
  absGet,
  BookError,
  ensureSpace,
  gatherAudio,
  isServerProblem,
  listAudiobooks,
  MAX_ATTEMPTS,
} from '../lib/pluginBooks.js'
import { readAlongState } from '../lib/readAlongState.js'

const DAY_MS = 24 * 60 * 60 * 1000
const RECENT_DAYS = 30
// Pieces handed over at a time, about an hour of audio. The program takes a while to
// start; more pieces at once would only need more disk.
const BATCH = 160
const BATCH_BYTES = BATCH * 30 * 32000
// A book with fewer words than this per hour is music or silence, not reading.
const MIN_WORDS_PER_HOUR = 1500

let live = null
export const audioTextLive = () => live

/** The books to do now, in order: asked for first, then lately listened to. */
export function pickBooks(audiobooks, books, recentIds) {
  const open = new Map(
    audiobooks.filter((b) => !b.ebookFormat && !b.noEbooks).map((b) => [b.id, b]),
  )
  const wanted = (id) => {
    const prev = books[id]
    if (!prev || prev.status === 'asked') return true
    return prev.status === 'failed' && prev.retry === true && prev.attempts < MAX_ATTEMPTS
  }
  const asked = Object.keys(books)
    .filter((id) => books[id].status === 'asked')
    .sort((a, b) => books[a].askedAt - books[b].askedAt)
  return [...new Set([...asked, ...recentIds])]
    .filter((id) => open.has(id) && wanted(id))
    .map((id) => open.get(id))
}

async function listen({ tracks, work, durationSec, signal, onPercent }) {
  const dir = path.join(work, 'pieces')
  await fs.mkdir(dir, { recursive: true })
  const words = []
  let batch = []
  const percentAt = (sec) => onPercent(Math.min(99, Math.floor((sec / durationSec) * 100)))
  const flush = async () => {
    if (!batch.length) return
    const heard = await transcribe(
      batch.map((p) => p.file),
      {
        scratch: work,
        signal,
        onPiece: (n) => percentAt(batch[Math.min(n, batch.length) - 1].at),
      },
    )
    for (const [i, result] of heard.entries()) words.push(...wordsFrom(result, batch[i].at))
    await Promise.all(batch.map((p) => fs.rm(p.file, { force: true })))
    batch = []
    if (!looksEnglish(words)) {
      throw new BookError('language', 'The recording does not sound like English')
    }
  }
  for (const track of tracks) {
    for await (const piece of pieces(track.file, dir, track.name, signal)) {
      batch.push({ file: piece.file, at: track.startSec + piece.startSec })
      if (batch.length >= BATCH) await flush()
    }
  }
  await flush()
  return words
}

async function processBook({ book, token, signal, step }) {
  const item = await absGet(token, `/api/items/${encodeURIComponent(book.id)}?expanded=1`, signal)
  if (item.media?.ebookFile) return null
  if (item.isFile) {
    throw new BookError('loose_file', 'The audiobook is a single file without a folder of its own')
  }
  const meta = item.media.metadata ?? {}
  if (meta.language && !understands(String(meta.language))) {
    throw new BookError('language', `The book's language is set to ${meta.language}`)
  }
  const work = path.join(toolDir(), 'work')
  await fs.rm(work, { recursive: true, force: true })
  await fs.mkdir(work, { recursive: true })
  try {
    step('preparing')
    await ensureSpace(work, BATCH_BYTES)
    const tracks = await gatherAudio({ item, dir: path.join(work, 'audio'), token, signal })
    const durationSec = Number(item.media.duration)
    step('listening', 0)
    const words = await listen({
      tracks,
      work,
      durationSec,
      signal,
      onPercent: (pct) => step('listening', pct),
    })
    if (words.length < (durationSec / 3600) * MIN_WORDS_PER_HOUR) {
      throw new BookError('no_speech', `Only ${words.length} words were heard`)
    }
    step('saving')
    const epub = buildEpub({
      id: item.id,
      title: meta.title || book.title,
      author: meta.authorName || '',
      sections: sections(words, item.media.chapters, durationSec),
    })
    return { file: await addEbook(item, epub, { token, signal }), words: words.length }
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {})
  }
}

export async function runAudioText(logger, signal = new AbortController().signal) {
  if (!(await audioTextState.get()).enabled) return 'Audio to text has not been added'
  let ready = 0
  let failed = 0
  try {
    if (!isInstalled()) {
      logger.info('Downloading what Audio to text needs')
      live = { phase: 'downloading', percent: 0 }
      await installTool({
        signal,
        onProgress: (done, total) => (live.percent = Math.floor((done / total) * 100)),
      })
    }
    live = { phase: 'checking' }
    const token = await getAdminCredential()
    if (!token) throw new Error('HearthShelf has no working admin access to AudiobookShelf')
    const audiobooks = await listAudiobooks(token, signal)
    const since = new Date(Date.now() - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10)
    const recent = await getInProgressItemIds(since)

    // Picked again after every book, so one asked for meanwhile is next.
    const tried = new Set()
    for (;;) {
      signal.throwIfAborted()
      const { books } = await audioTextState.get()
      const queue = pickBooks(audiobooks, books, recent).filter((b) => !tried.has(b.id))
      logger.progress(tried.size, tried.size + queue.length)
      const book = queue[0]
      if (!book) break
      tried.add(book.id)
      const attempts = (books[book.id]?.attempts ?? 0) + 1
      const startedAt = Date.now()
      const step = (name, percent = null) => {
        live = {
          phase: 'syncing',
          id: book.id,
          title: book.title,
          step: name,
          percent,
          left: queue.length,
        }
      }
      try {
        const done = await processBook({ book, token, signal, step })
        // Null: it got an ebook some other way in the meantime.
        await audioTextState.setBook(book.id, done && { status: 'ready', title: book.title })
        if (!done) continue
        ready++
        const minutes = ((Date.now() - startedAt) / 60000).toFixed(1)
        logger.info(`${book.title}: ${done.words} words written (${minutes} min)`)
      } catch (err) {
        if (signal.aborted || isServerProblem(err)) throw err
        failed++
        const reason = err.reason ?? 'error'
        const detail = String(err.message).slice(0, 600)
        logger.warn(`${book.title}: ${detail}`)
        await audioTextState.setBook(book.id, {
          status: 'failed',
          title: book.title,
          reason,
          detail,
          retry: reason === 'error',
          attempts,
        })
      }
    }
    return `${ready} ebook(s) written, ${failed} could not be done`
  } finally {
    live = null
    // The new ebooks are what Read with audio works on. Started after this job so
    // the two do not compete.
    if (ready && !signal.aborted && (await readAlongState.get()).enabled) {
      const { runJob } = await import('./runner.js')
      void runJob('read-along', { trigger: 'schedule' }).catch(() => {})
    }
  }
}
