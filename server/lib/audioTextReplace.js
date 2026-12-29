// When someone adds the real EPUB of a book we wrote one for: make the real one the
// book's ebook and delete ours.
//
// AudiobookShelf keeps using the ebook it found first, so without this the real one
// would sit unused. The only file ever deleted is one that carries our own mark for
// this very book and has not been changed since, and only once the real one is known
// to open and AudiobookShelf is using it.

import crypto from 'node:crypto'
import AdmZip from 'adm-zip'
import { OUR_EPUB_NAME } from './audioTextLibrary.js'
import { epubMark } from './audioTextWrite.js'
import { ABS_URL, absGet } from './pluginBooks.js'

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** The package file of an EPUB, or null when it cannot be read as one. */
function packageText(buf) {
  try {
    const zip = new AdmZip(buf)
    // Bought from a shop that locks its books: no reader of ours can open it.
    if (zip.getEntry('META-INF/rights.xml')) return null
    const container = zip.readAsText('META-INF/container.xml')
    const opf = container.match(/full-path\s*=\s*["']([^"']+)["']/)?.[1]
    const text = opf ? zip.readAsText(decodeURIComponent(opf)) : ''
    return /<([\w-]+:)?spine[\s>]/.test(text) ? text : null
  } catch {
    return null
  }
}

/** Ours and other people's EPUBs among a book's files. */
export function sortEpubs(item) {
  const epubs = (item.libraryFiles ?? []).filter(
    (f) => String(f.metadata?.ext).toLowerCase() === '.epub',
  )
  const ours = epubs.filter((f) => OUR_EPUB_NAME.test(f.metadata.filename))
  return { ours, others: epubs.filter((f) => !ours.includes(f)) }
}

/**
 * Returns 'replaced', 'kept' (the real one is used, but ours was edited so it
 * stays), or null when there is nothing to do.
 */
export async function replaceOurs(id, { token, signal, writtenSha }) {
  const itemPath = `/api/items/${encodeURIComponent(id)}`
  const read = () => absGet(token, `${itemPath}?expanded=1`, signal)
  const send = async (method, path) => {
    const res = await fetch(`${ABS_URL}${itemPath}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      signal,
    })
    await res.arrayBuffer()
    if (!res.ok) throw new Error(`AudiobookShelf answered ${res.status}`)
  }
  const download = async (file) => {
    const res = await fetch(`${ABS_URL}${itemPath}/ebook/${encodeURIComponent(file.ino)}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    })
    if (!res.ok) throw new Error(`AudiobookShelf answered ${res.status}`)
    return Buffer.from(await res.arrayBuffer())
  }

  const item = await read()
  const { ours, others } = sortEpubs(item)
  if (!ours.length || !others.length) return null

  const mine = []
  for (const file of ours) {
    const buf = await download(file)
    // Named like ours but without the mark: someone's own file. Leave it all alone.
    if (!packageText(buf)?.includes(epubMark(id))) return null
    mine.push({ file, edited: !!writtenSha && sha256(buf) !== writtenSha })
  }
  let real = null
  for (const file of others) {
    if (packageText(await download(file))) {
      real = file
      break
    }
  }
  if (!real) return null

  const inUse = item.media?.ebookFile?.ino
  if (!inUse || mine.some(({ file }) => file.ino === inUse)) {
    await send('PATCH', `/ebook/${encodeURIComponent(real.ino)}/status`)
    if ((await read()).media?.ebookFile?.ino !== real.ino) {
      throw new Error('AudiobookShelf did not switch to the new ebook')
    }
  }
  const unedited = mine.filter((m) => !m.edited)
  for (const { file } of unedited) await send('DELETE', `/file/${encodeURIComponent(file.ino)}`)
  return unedited.length === mine.length ? 'replaced' : 'kept'
}
