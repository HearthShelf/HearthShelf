// Turning recognised speech into an ebook. No I/O here except building the zip.

import AdmZip from 'adm-zip'

const SENTENCE_END = /[.?!]["'\u201d\u2019)]*$/
// A sentence followed by at least this much silence ends a paragraph...
const PARAGRAPH_PAUSE_SEC = 0.5
// ...and one this long ends at its next sentence anyway.
const PARAGRAPH_MAX_WORDS = 140
// Without chapters in the audiobook, a section this long keeps pages quick to open.
const SECTION_SEC = 30 * 60

/** One recognised piece as words: [{ text, at, end }] on the whole book's clock. */
export function wordsFrom({ tokens = [], timestamps = [] }, offsetSec) {
  const words = []
  for (const [i, raw] of tokens.entries()) {
    const text = raw.replace('\u2581', ' ')
    const at = offsetSec + (timestamps[i] ?? 0)
    if (text.startsWith(' ') || !words.length) words.push({ text: text.trim(), at, end: at })
    else Object.assign(words.at(-1), { text: words.at(-1).text + text, end: at })
  }
  return words.filter((w) => w.text)
}

/** Speech in a language the model does not know comes out as English-looking
 *  noise. Real English is full of these few words. */
export function looksEnglish(words) {
  if (words.length < 200) return true
  const common = new Set([
    'the',
    'a',
    'and',
    'to',
    'of',
    'in',
    'i',
    'it',
    'was',
    'that',
    'he',
    'you',
  ])
  const hits = words.filter((w) => common.has(w.text.toLowerCase().replace(/[^a-z]/g, ''))).length
  return hits / words.length > 0.12
}

export function paragraphs(words) {
  const out = []
  let current = []
  for (const [i, w] of words.entries()) {
    current.push(w.text)
    const next = words[i + 1]
    const pause = next ? next.at - w.end : Infinity
    const ends = SENTENCE_END.test(w.text)
    if (
      !next ||
      (ends && (pause >= PARAGRAPH_PAUSE_SEC || current.length >= PARAGRAPH_MAX_WORDS))
    ) {
      out.push(current.join(' '))
      current = []
    }
  }
  return out
}

/** Split into the audiobook's chapters: [{ title, paragraphs }]. */
export function sections(words, chapters, durationSec) {
  let marks = (chapters ?? [])
    .filter((c) => Number.isFinite(c?.start))
    .map((c, i) => ({ start: c.start, title: String(c.title || '').trim() || `Chapter ${i + 1}` }))
    .sort((a, b) => a.start - b.start)
  if (!marks.length) {
    marks = Array.from({ length: Math.max(1, Math.ceil(durationSec / SECTION_SEC)) }, (_, i) => ({
      start: i * SECTION_SEC,
      title: `Part ${i + 1}`,
    }))
  }
  marks[0].start = 0
  return marks
    .map((m, i) => ({
      title: m.title,
      paragraphs: paragraphs(
        words.filter((w) => w.at >= m.start && w.at < (marks[i + 1]?.start ?? Infinity)),
      ),
    }))
    .filter((s) => s.paragraphs.length)
}

const esc = (s) =>
  String(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const page = (title, body) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head><title>${esc(title)}</title></head>
<body>
${body}
</body>
</html>`

/** Written inside every ebook we make, so it can be told from any other. */
export const epubMark = (id) => `hearthshelf-audio-${esc(id)}`

/** The finished EPUB as a Buffer. */
export function buildEpub({ id, title, author, sections: parts, now = new Date() }) {
  const files = parts.map((s, i) => ({ ...s, name: `part${String(i + 1).padStart(4, '0')}.xhtml` }))
  const zip = new AdmZip({ noSort: true })
  const add = (name, text) => zip.addFile(name, Buffer.from(text, 'utf8'))
  // The format wants this first and not compressed.
  add('mimetype', 'application/epub+zip')
  zip.getEntry('mimetype').header.method = 0
  add(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  )
  add(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">${epubMark(id)}</dc:identifier>
<dc:title>${esc(title)}</dc:title>
${author ? `<dc:creator>${esc(author)}</dc:creator>\n` : ''}<dc:language>en</dc:language>
<meta property="dcterms:modified">${now.toISOString().slice(0, 19)}Z</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="about" href="about.xhtml" media-type="application/xhtml+xml"/>
${files.map((f, i) => `<item id="p${i + 1}" href="${f.name}" media-type="application/xhtml+xml"/>`).join('\n')}
</manifest>
<spine>
<itemref idref="about"/>
${files.map((_, i) => `<itemref idref="p${i + 1}"/>`).join('\n')}
</spine>
</package>`,
  )
  add(
    'OEBPS/nav.xhtml',
    page(
      title,
      `<nav epub:type="toc"><ol>
${files.map((f) => `<li><a href="${f.name}">${esc(f.title)}</a></li>`).join('\n')}
</ol></nav>`,
    ),
  )
  add(
    'OEBPS/about.xhtml',
    page(
      title,
      `<h1>${esc(title)}</h1>
${author ? `<p>${esc(author)}</p>\n` : ''}<p>HearthShelf wrote this text by listening to the audiobook. Names and unusual words may be spelled wrong.</p>`,
    ),
  )
  for (const f of files) {
    add(
      `OEBPS/${f.name}`,
      page(
        f.title,
        `<h2>${esc(f.title)}</h2>\n${f.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('\n')}`,
      ),
    )
  }
  return zip.toBuffer()
}
