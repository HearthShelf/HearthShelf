// Putting a finished ebook next to its audiobook. One new file is added; nothing
// already in the library is touched, and an existing file is never replaced.

import fs from 'node:fs/promises'
import path from 'node:path'
import { ABS_URL, absGet, BookError } from './pluginBooks.js'

const SCAN_WAIT_MS = 60 * 1000
const NAME_END = ' (from audio).epub'
export const OUR_EPUB_NAME = / \(from audio\)\.epub$/

/** The name AudiobookShelf would give a folder or file (its sanitizeFilename). An
 *  upload is only safe when it leaves the book's folder names as they are. */
export function absSafeName(name) {
  return (
    name
      .normalize('NFC')
      .replace(':', ' - ')
      // eslint-disable-next-line no-control-regex
      .replace(/[/?<>\\:*|"\x00-\x1f\x80-\x9f]/g, '')
      .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i, '')
      .replace(/[. ]+$/, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/** The upload fields that lead back to this book's own folder, or null when
 *  AudiobookShelf's upload cannot reach it. */
export function uploadFields(relPath) {
  const parts = String(relPath ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
  if (!parts.length || parts.length > 3) return null
  // Folder names are limited to 255 bytes, counted as two per character.
  if (parts.some((p) => absSafeName(p) !== p || p.length > 127)) return null
  if (parts.length === 1) return { title: parts[0] }
  if (parts.length === 2) return { author: parts[0], title: parts[1] }
  return { author: parts[0], series: parts[1], title: parts[2] }
}

async function upload(item, name, epub, token, signal) {
  const fields = uploadFields(item.relPath)
  if (!fields || !item.libraryId || !item.folderId) return false
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  form.set('library', item.libraryId)
  form.set('folder', item.folderId)
  form.set('0', new Blob([epub], { type: 'application/epub+zip' }), name)
  const res = await fetch(`${ABS_URL}/api/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    signal,
  })
  await res.arrayBuffer()
  return res.ok
}

// For folders the upload cannot name, when this server can see the library itself.
async function writeBeside(item, name, epub) {
  const target = path.join(String(item.path), name)
  try {
    const dir = await fs.stat(item.path)
    await fs.writeFile(target, epub, { flag: 'wx' })
    await fs.chown(target, dir.uid, dir.gid).catch(() => {})
    return true
  } catch {
    return false
  }
}

const readItem = (id, token, signal) =>
  absGet(token, `/api/items/${encodeURIComponent(id)}?expanded=1`, signal)

export async function addEbook(item, epub, { token, signal }) {
  const base = absSafeName(String(item.media?.metadata?.title || 'Book'))
    .slice(0, 90)
    .trim()
  const name = `${base || 'Book'}${NAME_END}`
  if (!(await upload(item, name, epub, token, signal)) && !(await writeBeside(item, name, epub))) {
    throw new BookError('not_writable', "The ebook could not be saved in the book's folder")
  }
  await fetch(`${ABS_URL}/api/items/${encodeURIComponent(item.id)}/scan`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    signal,
  }).then((r) => r.arrayBuffer())
  const until = Date.now() + SCAN_WAIT_MS
  while (Date.now() < until) {
    const now = await readItem(item.id, token, signal)
    if (now.media?.ebookFile) return name
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new BookError('not_shown', `${name} was saved, but AudiobookShelf has not picked it up`)
}
