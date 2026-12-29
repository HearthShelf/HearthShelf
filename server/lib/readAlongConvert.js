// Turns the aligner's output into HearthShelf's Read with audio timings.
//
// The aligner works on its own copy of the EPUB, where every sentence is wrapped
// in a tag with an id, and writes a small zip of JSON that says which id is
// spoken when. We translate each id into a character range of the ORIGINAL
// ebook, so the book in the library is never changed and no copy is kept.

import path from 'node:path'
import AdmZip from 'adm-zip'
import { Parser } from 'htmlparser2'

const posix = path.posix
// Same set as the page engine's isSpace (packages/core readAlongEngine.ts):
// both sides must count the same characters.
const SPACE_RE = /\s+/g

/** The body's text without whitespace, and where each element with an id sits
 *  in it as [first character, count]. */
export function readBody(markup) {
  let inBody = false
  let skip = 0
  let length = 0
  const text = []
  const ids = new Map()
  const open = []
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (name === 'body') inBody = true
        if (name === 'script' || name === 'style') skip++
        open.push({ id: attrs.id, at: length })
      },
      ontext(data) {
        if (!inBody || skip) return
        const t = data.replace(SPACE_RE, '')
        if (!t) return
        text.push(t)
        length += t.length
      },
      onclosetag(name) {
        const el = open.pop()
        if (el?.id && !ids.has(el.id)) ids.set(el.id, [el.at, length - el.at])
        if (name === 'script' || name === 'style') skip--
        if (name === 'body') inBody = false
      },
    },
    { decodeEntities: true, recognizeSelfClosing: true, recognizeCDATA: true },
  )
  parser.end(markup)
  return { text: text.join(''), ids }
}

function openEpub(file) {
  const zip = new AdmZip(file)
  const read = (name) => zip.getEntry(name)?.getData().toString('utf8') ?? null
  const container = read('META-INF/container.xml') ?? ''
  const opf = container.match(/full-path\s*=\s*["']([^"']+)["']/)?.[1]
  if (!opf) throw new Error('the ebook has no package file')
  const dir = posix.dirname(decode(opf))
  return { read, base: dir === '.' ? '' : dir }
}

function decode(s) {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Every spoken clip in the package, in reading order. */
function* clips(guided) {
  for (const node of guided ?? []) {
    if (node.audioref && node.textref) yield node
    yield* clips(node.children)
  }
}

/**
 * @param tracks [{ name, startSec }] - the audio files as handed to the aligner
 *   (name without extension) and where each begins in the whole book.
 * @returns { timings, matched, total } - how many sentences were really heard,
 *   out of how many the ebook has.
 */
export function convertTimings({ originalEpub, markedEpub, packageFile, tracks, durationSec }) {
  const original = openEpub(originalEpub)
  const marked = openEpub(markedEpub)
  const pkg = new AdmZip(packageFile)
  const readJson = (name) => JSON.parse(pkg.getEntry(name).getData().toString('utf8'))
  const starts = new Map(tracks.map((t) => [t.name, t.startSec]))

  const docs = new Map()
  const docFor = (ref) => {
    if (docs.has(ref)) return docs.get(ref)
    // The aligner names pages by their path in the zip; readers name them
    // relative to the package file.
    const zipPath = posix.normalize(decode(ref))
    const href = posix.relative(original.base, zipPath)
    const before = original.read(zipPath)
    const after = marked.read(zipPath)
    let doc = null
    if (before != null && after != null) {
      const a = readBody(before)
      const b = readBody(after)
      // A page whose letters changed would be highlighted in the wrong place.
      if (a.text === b.text) doc = { href, chars: a.text.length, ids: b.ids, s: [] }
    }
    docs.set(ref, doc)
    return doc
  }

  let matched = 0
  let total = 0
  for (const entry of readJson('manifest.json').readingOrder ?? []) {
    for (const clip of clips(readJson(entry.href).guided)) {
      const role = String(clip.role?.[0] ?? '').replace('storyteller:', '')
      if (role === 'audio-only') continue
      total++
      if (role === 'matched') matched++
      if (role === 'dropped') continue
      const [ref, id] = clip.textref.split('#')
      const at = clip.audioref.match(/^([^#]+)#t=([\d.]*),([\d.]+)$/)
      const range = docFor(ref)?.ids.get(decode(id ?? ''))
      if (!at || !range?.[1]) continue
      const offset = starts.get(posix.parse(decode(at[1])).name)
      if (offset === undefined) continue
      const from = Number(at[2] || 0)
      docFor(ref).s.push(
        range[0],
        range[1],
        Math.round((offset + from) * 1000),
        Math.max(0, Math.round((Number(at[3]) - from) * 1000)),
      )
    }
  }
  return {
    timings: {
      version: 1,
      durationSec,
      docs: [...docs.values()]
        .filter((d) => d?.s.length)
        .map(({ href, chars, s }) => ({ href, chars, s })),
    },
    matched,
    total,
  }
}

/** The ebook's own language code ("en-US"), or '' when it does not say. */
export function epubLanguage(file) {
  try {
    const zip = new AdmZip(file)
    const container = zip.getEntry('META-INF/container.xml').getData().toString('utf8')
    const opf = container.match(/full-path\s*=\s*["']([^"']+)["']/)[1]
    const xml = zip.getEntry(decode(opf)).getData().toString('utf8')
    return xml.match(/<dc:language[^>]*>\s*([^<\s]+)/i)?.[1] ?? ''
  } catch {
    return ''
  }
}
