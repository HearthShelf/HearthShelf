// How plugins read the library: through AudiobookShelf, one book at a time.

import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { getInProgressItemIds } from './absdb.js'
import { getAdminCredential } from './duplicateCleanup.js'
import { includedAudioFiles } from './partPlan.js'
import { downloadTo } from './pluginTool.js'

export const ABS_URL = (process.env.ABS_SERVER_URL || 'http://127.0.0.1:13378').replace(/\/$/, '')
const PAGE_SIZE = 500
const SPARE_BYTES = 500 * 1024 * 1024
// A book that fails for a passing reason (network, a crash) is tried this often.
export const MAX_ATTEMPTS = 3

/** Something about this book, not the server: reported with the book. */
export class BookError extends Error {
  constructor(reason, message) {
    super(message)
    this.reason = reason
  }
}

export async function absGet(token, urlPath, signal) {
  const res = await fetch(`${ABS_URL}${urlPath}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })
  if (!res.ok) throw new Error(`AudiobookShelf answered ${res.status}`)
  return res.json()
}

/** Every audiobook: [{ id, title, updatedAt, addedAt, durationSec, language, isFile,
 *  ebookFormat, noEbooks }]. */
export async function listAudiobooks(token, signal) {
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
        if (!(m.duration > 0)) continue
        out.push({
          id: String(it.id),
          title: String(m.metadata?.title || 'Untitled'),
          updatedAt: Number(it.updatedAt) || 0,
          addedAt: Number(it.addedAt) || 0,
          durationSec: Number(m.duration),
          language: String(m.metadata?.language ?? ''),
          isFile: it.isFile === true,
          ebookFormat: m.ebookFormat ? String(m.ebookFormat).toLowerCase() : null,
          noEbooks: lib.settings?.audiobooksOnly === true,
        })
      }
      if (results.length < PAGE_SIZE) break
    }
  }
  return out
}

export const totals = (list) => ({
  books: list.length,
  hours: list.reduce((n, b) => n + b.durationSec, 0) / 3600,
})

const DAY_MS = 24 * 60 * 60 * 1000
const RECENT_DAYS = 30
// How long a look at the library stays good enough.
export const LIBRARY_MS = 10 * 60 * 1000

let library = null // { at, audiobooks, recent: ids, latest listened to first }
let looking = null

export async function lookAtLibrary(token, signal) {
  const audiobooks = await listAudiobooks(token, signal)
  const since = new Date(Date.now() - RECENT_DAYS * DAY_MS).toISOString().slice(0, 10)
  library = { at: Date.now(), audiobooks, recent: await getInProgressItemIds(since) }
  return library
}

/** The last look at the library, for a page: null the first time. When it is getting
 *  old a new one starts, which is not waited for. */
export function lastLook() {
  if (!looking && Date.now() - (library?.at ?? 0) > LIBRARY_MS) {
    looking = getAdminCredential()
      .then((token) => token && lookAtLibrary(token))
      .catch(() => {})
      .finally(() => (looking = null))
  }
  return library
}

export async function ensureSpace(dir, bytes) {
  const s = await fs.statfs(dir)
  if (s.bavail * s.bsize < bytes + SPARE_BYTES) {
    throw new BookError('disk_full', 'There is not enough free disk space')
  }
}

/** True when the server is the problem, not this book: stop the run instead of
 *  failing one book after another. */
export const isServerProblem = (err) =>
  err.reason === 'disk_full' || ['ENOSPC', 'memory', 'card', 'abs_down'].includes(err.code)

/** After a book failed for no clear reason: throws when AudiobookShelf itself has
 *  stopped answering, so one restart is not counted against every book. */
export async function assertAbsAnswers(token, signal) {
  await absGet(token, '/api/libraries', signal).catch((err) => {
    throw Object.assign(new Error(`AudiobookShelf is not answering: ${err.message}`), {
      code: 'abs_down',
    })
  })
}

/** Put the book's audio in `dir`, in playing order. Files this server can see
 *  are linked; otherwise they are copied from AudiobookShelf. */
export async function gatherAudio({ item, dir, token, signal }) {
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
    tracks.push({ name, file: dest, startSec })
    startSec += durations[i]
  }
  return tracks
}
