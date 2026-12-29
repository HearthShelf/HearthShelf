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
const { pickBooks, pickNow } = await import('../lib/audioTextPick.js')
const { audioTextState, changeSettings, settingsOf } = await import('../lib/audioTextState.js')
const { loadPartial, savePartial } = await import('../lib/audioTextPartial.js')
const { replaceOurs, sha256 } = await import('../lib/audioTextReplace.js')
const { AUDIO_TEXT_DEFAULTS, pluginEventText } = await import('@hearthshelf/core')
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

const b = (id, more) => ({
  id,
  title: id,
  addedAt: 100,
  durationSec: 3600,
  language: '',
  isFile: false,
  ebookFormat: null,
  noEbooks: false,
  ...more,
})
const picked = (list, state, recent = []) =>
  pickBooks(list, { books: {}, data: {}, ...state }, recent).map((x) => x.id)

test('asked-for books come first, and only books without an ebook are done', () => {
  const all = [b('a'), b('b'), b('c'), b('d', { ebookFormat: 'pdf' }), b('e', { noEbooks: true })]
  const books = {
    c: { status: 'asked', askedAt: 2 },
    b: { status: 'asked', askedAt: 1 },
    x: { status: 'asked', askedAt: 0 },
  }
  assert.deepEqual(picked(all, { books }, ['a', 'c', 'd', 'e']), ['b', 'c', 'a'])
  const one = (prev) => picked(all, { books: { a: prev } }, ['a'])
  assert.deepEqual(one({ status: 'ready' }), [], 'a deleted ebook is not remade')
  assert.deepEqual(one({ status: 'failed', retry: true, attempts: 1 }), ['a'])
  assert.deepEqual(one({ status: 'failed', retry: true, attempts: 3 }), [])
  assert.deepEqual(picked(all, {}), [], 'nothing asked for, nothing being read')
})

test('the settings decide which other books are done', () => {
  const all = [
    b('old', { addedAt: 10 }),
    b('new', { addedAt: 200 }),
    b('german', { language: 'German' }),
    b('loose', { isFile: true }),
  ]
  const data = (settings, more) => ({ data: { settings, ...more } })
  assert.deepEqual(picked(all, data({ listening: false }), ['old']), [])
  assert.deepEqual(picked(all, data({ future: true }, { futureSince: 150 })), ['new'])
  assert.deepEqual(picked(all, data({ future: true })), [], 'not before it was turned on')
  assert.deepEqual(picked(all, data({ all: true })), ['new', 'old'])
  assert.deepEqual(picked(all, data({ all: true }), ['old']), ['old', 'new'])
  assert.deepEqual(picked(all, data({}, { convertAllAt: 150 })), ['old'], 'only what was there')
})

test('outside the hours only asked-for books go on, and they take the first place', () => {
  const settings = { ...AUDIO_TEXT_DEFAULTS, hours: { from: '22:00', to: '06:00' } }
  const queue = [b('ask', { asked: true }), b('one'), b('two')]
  const now = (clock, limit, ids = []) =>
    pickNow(queue, settings, { clock, limit, activeIds: new Set(ids) }).map((x) => x.id)
  assert.deepEqual(now('12:00', 2), ['ask'])
  assert.deepEqual(now('23:30', 2), ['ask', 'one'])
  assert.deepEqual(now('05:59', 2, ['two']), ['ask', 'two'], 'one under way keeps its place')
  assert.deepEqual(now('06:00', 2, ['two']), ['ask'], 'the hours are over')
  assert.deepEqual(now('23:30', 1, ['two']), ['ask'], 'an asked-for book does not wait')
})

test('settings: bad values are ignored, and turning on new books starts from now', async () => {
  await changeSettings({ atOnce: 99, hours: { from: '25:00', to: 'x' }, listening: 'no', junk: 1 })
  assert.deepEqual(settingsOf(await audioTextState.get()), { ...AUDIO_TEXT_DEFAULTS, atOnce: 4 })
  await changeSettings({ future: true, atOnce: 1, hours: { from: '01:00', to: '07:00' } }, 500)
  await changeSettings({ replace: false }, 900)
  const state = await audioTextState.get()
  assert.equal(state.data.futureSince, 500)
  assert.deepEqual(settingsOf(state).hours, { from: '01:00', to: '07:00' })
  await changeSettings({ ...AUDIO_TEXT_DEFAULTS })
  assert.deepEqual(settingsOf(await audioTextState.get()), AUDIO_TEXT_DEFAULTS)
})

test('a half-done book goes on from where it was, unless its audio changed', async () => {
  const at = { words: say('One two.', 5), track: 1, bytes: 640, sec: 9 }
  await savePartial('p1', 'k', at)
  assert.deepEqual(await loadPartial('p1', 'k'), at)
  assert.equal(await loadPartial('p1', 'other'), null)
  assert.equal(await loadPartial('nope', 'k'), null)
})

// --- swapping ours for the real one, against a stand-in for AudiobookShelf

const makeEpub = (id) =>
  buildEpub({ id, title: 'T', author: '', sections: [{ title: 'One', paragraphs: ['Hi.'] }] })
const realEpub = () => {
  const z = new AdmZip()
  z.addFile('META-INF/container.xml', Buffer.from('<rootfile full-path="c.opf"/>'))
  z.addFile('c.opf', Buffer.from('<package><spine></spine></package>'))
  return z.toBuffer()
}
async function swap(files, { primary = 'ours', writtenSha } = {}) {
  const did = []
  const lib = new Map(Object.entries(files))
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, { method = 'GET' } = {}) => {
    const p = new URL(url).pathname.replace('/api/items/i1', '')
    const ino = p.split('/')[2]
    if (method !== 'GET') did.push(`${method} ${p}`)
    if (method === 'PATCH') primary = ino
    if (method === 'DELETE') lib.delete(ino)
    if (method === 'GET' && p.startsWith('/ebook/')) return new Response(lib.get(ino).buf)
    if (method !== 'GET') return new Response('OK')
    return Response.json({
      media: { ebookFile: { ino: primary } },
      libraryFiles: [...lib].map(([i, f]) => ({
        ino: i,
        metadata: { filename: f.name, ext: path.extname(f.name) },
      })),
    })
  }
  try {
    return { result: await replaceOurs('i1', { token: 't', writtenSha }), did }
  } finally {
    globalThis.fetch = realFetch
  }
}
const ours = { name: 'T (from audio).epub', buf: makeEpub('i1') }

test('a real ebook takes over and only ours is deleted', async () => {
  const both = { ours, real: { name: 'T.epub', buf: realEpub() } }
  assert.deepEqual(await swap(both), {
    result: 'replaced',
    did: ['PATCH /ebook/real/status', 'DELETE /file/ours'],
  })
  assert.deepEqual((await swap(both, { primary: 'real' })).did, ['DELETE /file/ours'])
})

test('nothing is deleted when the other file is no good or ours is not ours', async () => {
  const real = { name: 'T.epub', buf: realEpub() }
  const nothing = { result: null, did: [] }
  assert.deepEqual(await swap({ ours }), nothing, 'no other ebook')
  assert.deepEqual(await swap({ ours, real: { name: 'T.pdf', buf: real.buf } }), nothing, 'a pdf')
  assert.deepEqual(
    await swap({ ours, real: { name: 'T.epub', buf: Buffer.from('half a download') } }),
    nothing,
  )
  assert.deepEqual(await swap({ ours: { name: ours.name, buf: real.buf }, real }), nothing)
  assert.deepEqual(await swap({ ours: { name: ours.name, buf: makeEpub('i2') }, real }), nothing)
})

test('an edited copy of ours is kept, but the real one is used', async () => {
  const both = { ours, real: { name: 'T.epub', buf: realEpub() } }
  assert.deepEqual(await swap(both, { writtenSha: 'something else' }), {
    result: 'kept',
    did: ['PATCH /ebook/real/status'],
  })
  assert.equal((await swap(both, { writtenSha: sha256(ours.buf) })).result, 'replaced')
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
  assert.equal(await ask(admin, 'POST', '/hs/plugins/audio-text/convert-all'), 409)
  assert.equal(await ask(user, 'POST', '/hs/plugins/audio-text/settings'), 403)
  assert.equal(await ask(admin, 'POST', '/hs/plugins/read-along/convert-all'), 404)
  assert.equal(await ask(admin, 'POST', '/hs/plugins/nope/add'), 404)
  assert.equal(await ask(admin, 'GET', '/hs/plugins/read-along/history'), 200)
  assert.equal(await ask(user, 'GET', '/hs/plugins/read-along/history'), 403)
})

test('a program is not started when there is too little memory for it', async () => {
  await assert.rejects(
    runProgram(process.execPath, ['-e', '0'], { home: dir, scratch: dir, needsBytes: 1e15 }),
    { code: 'memory' },
  )
  await runProgram(process.execPath, ['-e', '0'], { home: dir, scratch: dir, needsBytes: 1 })
})

test('the history tells what happened, a restart included', async () => {
  await audioTextState.setBook('h1', { status: 'ready', title: 'Before' })
  await audioTextState.setUnderWay([{ id: 'h2', title: 'Cut off' }])
  await audioTextState.noteInterrupted()
  await audioTextState.noteInterrupted()
  await audioTextState.note({ id: 'h2', title: 'Cut off', what: 'ready', minutes: 95 })
  const events = await audioTextState.history()
  assert.deepEqual(
    events.map((e) => [e.id, e.what, e.at === null]),
    [
      ['h2', 'ready', false],
      ['h2', 'interrupted', false],
      ['h1', 'ready', true],
    ],
  )
  assert.equal(pluginEventText('audio-text', events[0]), 'Ebook written in 1.6 hours')
})
