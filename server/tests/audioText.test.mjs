import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hs-audio-text-'))
process.env.QG_DATA_DIR = dir
const { buildEpub, looksEnglish, paragraphs, sections, wordsFrom } =
  await import('../lib/audioTextWrite.js')
const { cutPoint } = await import('../lib/audioTextAudio.js')
const { absSafeName, addEbook, uploadFields } = await import('../lib/audioTextLibrary.js')
const { runProgram } = await import('../lib/pluginTool.js')
const { pickBooks } = await import('../jobs/audioText.js')
const { handlePlugins } = await import('../routes/plugins.js')
const { readBody } = await import('../lib/readAlongConvert.js')
const { closeDb } = await import('../db.js')
test.after(async () => {
  closeDb()
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
})

const say = (text, at, gap = 0.3) =>
  text.split(' ').map((t, i) => ({ text: t, at: at + i * gap, end: at + i * gap }))

test('pieces of words are joined and timed on the whole book clock', () => {
  const words = wordsFrom(
    { tokens: [' D', 'on', 'ut', ' s', 'at', '.'], timestamps: [0.4, 0.5, 0.6, 1, 1.1, 1.2] },
    100,
  )
  assert.deepEqual(
    words.map((w) => w.text),
    ['Donut', 'sat.'],
  )
  assert.equal(words[1].at, 101)
  assert.equal(words[1].end, 101.2)
})

test('a paragraph ends at a sentence with a pause, never in the middle of one', () => {
  const words = [
    ...say('He sat down.', 0),
    ...say('Then he stood.', 1),
    ...say('A long', 5),
    ...say('pause here.', 9),
  ]
  assert.deepEqual(paragraphs(words), ['He sat down. Then he stood.', 'A long pause here.'])
})

test('text is split at the chapters, and empty ones are left out', () => {
  const words = [...say('One.', 2), ...say('Two.', 12)]
  const chapters = [
    { start: 1, title: 'Start' },
    { start: 5, title: 'Silence' },
    { start: 10, title: '' },
  ]
  assert.deepEqual(sections(words, chapters, 20), [
    { title: 'Start', paragraphs: ['One.'] },
    { title: 'Chapter 3', paragraphs: ['Two.'] },
  ])
  assert.deepEqual(
    sections([...say('One.', 2), ...say('Two.', 1900)], [], 3000).map((s) => s.title),
    ['Part 1', 'Part 2'],
  )
})

test('the ebook is well formed and keeps awkward characters', () => {
  const buf = buildEpub({
    id: 'x',
    title: 'Salt & <Sand>',
    author: 'A "B" C',
    sections: [{ title: 'One & Two', paragraphs: ['1 < 2 & 3.'] }],
  })
  assert.equal(buf.subarray(30, 38).toString(), 'mimetype')
  assert.equal(buf.subarray(38, 58).toString(), 'application/epub+zip')
  const zip = new AdmZip(buf)
  assert.match(zip.readAsText('OEBPS/content.opf'), /<dc:title>Salt &amp; &lt;Sand&gt;<\/dc:title>/)
  assert.match(zip.readAsText('OEBPS/part0001.xhtml'), /<p>1 &lt; 2 &amp; 3\.<\/p>/)
  assert.ok(readBody(zip.readAsText('OEBPS/part0001.xhtml')))
})

test('noise in another language is told apart from English', () => {
  const english = say('he said that it was the end of a day and I went to bed in it', 0)
  const noise = say('ick been hear on dust vetter ist share den goot mit herr nick', 0)
  assert.equal(looksEnglish(Array(30).fill(english).flat()), true)
  assert.equal(looksEnglish(Array(30).fill(noise).flat()), false)
  assert.equal(looksEnglish(noise), true, 'too little to judge')
})

test('audio is cut where it is quiet', () => {
  const samples = new Int16Array(30 * 16000).fill(1000)
  samples.fill(0, 21 * 16000, 21.5 * 16000)
  const at = cutPoint(samples) / 16000
  assert.ok(at > 21 && at < 21.5, String(at))
})

test('an upload is only used when it leads back to the same folder', () => {
  assert.deepEqual(uploadFields('Matt/Carl/Book 1'), {
    author: 'Matt',
    series: 'Carl',
    title: 'Book 1',
  })
  assert.deepEqual(uploadFields('Book 1'), { title: 'Book 1' })
  for (const p of [
    '',
    'a/b/c/d',
    'Matt/Who?',
    'Matt/Trailing.',
    'Matt/two  spaces',
    '../x',
    '..',
  ]) {
    assert.equal(uploadFields(p), null, p)
  }
  assert.equal(absSafeName('Carl: The "Best"?'), 'Carl - The Best')
})

test('saving never replaces a file that is already there', async () => {
  const folder = path.join(dir, 'a', 'b', 'c', 'book')
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, 'T (from audio).epub'), 'mine')
  await assert.rejects(
    addEbook(
      { id: 'i', path: folder, relPath: 'a/b/c/book', media: { metadata: { title: 'T' } } },
      Buffer.from('new'),
      { token: 't' },
    ),
    { reason: 'not_writable' },
  )
  assert.equal(await fs.readFile(path.join(folder, 'T (from audio).epub'), 'utf8'), 'mine')
})

test('asked-for books come first, and only books without an ebook are done', () => {
  const b = (id, more) => ({ id, ebookFormat: null, noEbooks: false, ...more })
  const all = [b('a'), b('b'), b('c'), b('d', { ebookFormat: 'pdf' }), b('e', { noEbooks: true })]
  const books = {
    c: { status: 'asked', askedAt: 2 },
    b: { status: 'asked', askedAt: 1 },
    x: { status: 'asked', askedAt: 0 },
  }
  const ids = (bk, recent) => pickBooks(all, bk, recent).map((x) => x.id)
  assert.deepEqual(ids(books, ['a', 'c', 'd', 'e']), ['b', 'c', 'a'])
  assert.deepEqual(ids({ a: { status: 'ready' } }, ['a']), [], 'a deleted ebook is not remade')
  assert.deepEqual(ids({ a: { status: 'failed', retry: true, attempts: 1 } }, ['a']), ['a'])
  assert.deepEqual(ids({ a: { status: 'failed', retry: true, attempts: 3 } }, ['a']), [])
  assert.deepEqual(ids({}, []), [], 'nothing asked for, nothing being read')
})

test('only an admin can use plugins, and a book cannot be asked for before adding', async () => {
  const ask = async (ctx, method, url) => {
    let status
    const res = { writeHead: (s) => (status = s), setHeader() {}, end() {} }
    await handlePlugins({ method, headers: {} }, res, new URL(`http://x${url}`), ctx)
    return status
  }
  const user = { role: 'user' }
  const admin = { role: 'admin' }
  assert.equal(await ask(null, 'GET', '/hs/plugins'), 401)
  assert.equal(await ask(user, 'GET', '/hs/plugins'), 403)
  assert.equal(await ask(user, 'POST', '/hs/plugins/audio-text/books/i1'), 403)
  assert.equal(await ask(admin, 'GET', '/hs/plugins'), 200)
  assert.equal(await ask(admin, 'POST', '/hs/plugins/audio-text/books/i1'), 409)
  assert.equal(await ask(admin, 'POST', '/hs/plugins/nope/add'), 404)
})

test('a program is not started when there is too little memory for it', async () => {
  await assert.rejects(
    runProgram(process.execPath, ['-e', '0'], { home: dir, scratch: dir, needsBytes: 1e15 }),
    { code: 'memory' },
  )
  await runProgram(process.execPath, ['-e', '0'], { home: dir, scratch: dir, needsBytes: 1 })
})
