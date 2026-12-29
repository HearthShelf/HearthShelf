// Read with audio timings on disk: one JSON file per book under
// QG_DATA_DIR/readalong/. They are made from the library (an ebook plus its
// audiobook), so they can always be made again.
//
// Each file remembers which ebook file and audio length it was made from. When
// either changes the timings no longer describe the book, and are not served.

import fs from 'node:fs/promises'
import path from 'node:path'
import { parseReadAlongTimings } from '@hearthshelf/core'

const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
// Re-tagging a file can shift its reported length by a moment.
const DURATION_TOLERANCE_SEC = 2

export function readAlongDir() {
  return path.join(process.env.QG_DATA_DIR || '/app/data', 'readalong')
}

function fileFor(itemId, dir) {
  if (!ITEM_ID_RE.test(itemId)) throw new Error('bad item id')
  return path.join(dir, `${itemId}.json`)
}

/** What the timings depend on, from an expanded ABS item. Null when the book
 *  does not have both an EPUB and audio. */
export function readAlongSource(item) {
  const ebook = item?.media?.ebookFile
  const durationSec = Number(item?.media?.duration)
  if (!ebook?.ino || String(ebook.ebookFormat).toLowerCase() !== 'epub') return null
  if (!(durationSec > 0)) return null
  return {
    ebookIno: String(ebook.ino),
    ebookSize: Number(ebook.metadata?.size) || 0,
    durationSec,
  }
}

export function sourceMatches(saved, current) {
  return (
    !!saved &&
    !!current &&
    saved.ebookIno === current.ebookIno &&
    saved.ebookSize === current.ebookSize &&
    Math.abs(saved.durationSec - current.durationSec) <= DURATION_TOLERANCE_SEC
  )
}

export async function saveReadAlong(itemId, source, timings, dir = readAlongDir()) {
  const valid = parseReadAlongTimings(timings)
  if (!valid) throw new Error('invalid read-along timings')
  const file = fileFor(itemId, dir)
  await fs.mkdir(dir, { recursive: true })
  // Renamed into place so a reader never sees half a file.
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify({ source, timings: valid }))
  await fs.rename(tmp, file)
}

/** { source, timings } or null when there are none (or the file is damaged). */
export async function loadReadAlong(itemId, dir = readAlongDir()) {
  let raw
  try {
    raw = await fs.readFile(fileFor(itemId, dir), 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  try {
    const saved = JSON.parse(raw)
    const timings = parseReadAlongTimings(saved?.timings)
    return timings ? { source: saved.source, timings } : null
  } catch {
    return null
  }
}
