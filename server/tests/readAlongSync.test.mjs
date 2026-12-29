import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hs-readalong-sync-'))
process.env.QG_DATA_DIR = dir
const { convertTimings, readBody } = await import('../lib/readAlongConvert.js')
const { modelArgs, modelFor } = await import('../lib/readAlongTool.js')
const { needsWork, pickReadAlong } = await import('../jobs/readAlongSync.js')
const { readAlongSettings, readAlongState: state } = await import('../lib/readAlongState.js')
const { allowedCores } = await import('../lib/pluginTool.js')
const { closeDb } = await import('../db.js')
const { handlePlugins } = await import('../routes/plugins.js')
test.after(async () => {
  closeDb()
  // Windows can hold the database file a moment longer; it is only a temp folder.
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
})

function zip(name, files) {
  const z = new AdmZip()
  for (const [k, v] of Object.entries(files)) z.addFile(k, Buffer.from(v))
  const file = path.join(dir, name)
  z.writeZip(file)
  return file
}
const page = (body) => `<html><head><title>No</title></head><body>${body}</body></html>`
const container =
  '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>'
const epub = (name, pages) =>
  zip(name, {
    'META-INF/container.xml': container,
    'OEBPS/content.opf': '<package/>',
    ...Object.fromEntries(Object.entries(pages).map(([k, v]) => [`OEBPS/${k}`, page(v)])),
  })
const clip = (role, text, audio) => ({
  role: [`storyteller:${role}`],
  textref: text,
  audioref: audio,
})

test('characters are counted without whitespace, scripts or the head', () => {
  const r = readBody(
    page('<p id="a">Caf\u00e9&nbsp;&amp; <b id="b">tea</b></p><script>x</script><a id="c"/>!'),
  )
  assert.equal(r.text, 'Caf\u00e9&tea!')
  assert.deepEqual(r.ids.get('a'), [0, 8])
  assert.deepEqual(r.ids.get('b'), [5, 3])
})

test('clips become ranges of the original ebook, on the whole book clock', () => {
  const guided = [
    {
      children: [
        clip('audio-only', 'OEBPS/text/one%20a.xhtml#s0', 'Audio/0001.mp3#t=0,2'),
        clip('matched', 'OEBPS/text/one%20a.xhtml#s0', 'Audio/0001.mp3#t=2,3.5'),
        clip('matched', 'OEBPS/text/one%20a.xhtml#s1', 'Audio/0002.mp3#t=1,2'),
        clip('dropped', 'OEBPS/text/one%20a.xhtml#s1', 'Audio/0002.mp3#t=2,2'),
        clip('matched', 'OEBPS/text/two.xhtml#t0', 'Audio/0002.mp3#t=5,6'),
      ],
    },
  ]
  const out = convertTimings({
    originalEpub: epub('o.epub', {
      'text/one a.xhtml': '<p>Hi there. You.</p>',
      'text/two.xhtml': 'Old',
    }),
    markedEpub: epub('m.epub', {
      'text/one a.xhtml': '<p><span id="s0">Hi there.</span> <span id="s1">You.</span></p>',
      'text/two.xhtml': '<span id="t0">New</span>',
    }),
    packageFile: zip('o.gnp', {
      'manifest.json': JSON.stringify({ readingOrder: [{ href: 'GND/a.json' }] }),
      'GND/a.json': JSON.stringify({ guided }),
    }),
    tracks: [
      { name: '0001', startSec: 0 },
      { name: '0002', startSec: 10 },
    ],
    durationSec: 20,
  })
  assert.deepEqual(out.timings.docs, [
    { href: 'text/one a.xhtml', chars: 12, s: [0, 8, 2000, 1500, 8, 4, 11000, 1000] },
  ])
  assert.equal(out.matched, 3)
  assert.equal(out.total, 4)
})

test('a book is redone only when it changed or failed for a passing reason', () => {
  const c = { updatedAt: 5 }
  assert.equal(needsWork(c, undefined), true)
  assert.equal(needsWork(c, { status: 'ready', updatedAt: 5 }), false)
  assert.equal(needsWork(c, { status: 'ready', updatedAt: 4 }), true)
  assert.equal(needsWork(c, { status: 'failed', updatedAt: 5, retry: false, attempts: 1 }), false)
  assert.equal(needsWork(c, { status: 'failed', updatedAt: 5, retry: true, attempts: 1 }), true)
  assert.equal(needsWork(c, { status: 'failed', updatedAt: 5, retry: true, attempts: 3 }), false)
})

test('trying again forgets failures and keeps finished books', async () => {
  await state.setEnabled(true)
  await state.setBook('a', { status: 'ready', title: 'A' })
  await state.setBook('b', { status: 'failed', title: 'B' })
  await state.clearFailures()
  const saved = JSON.parse(await fs.readFile(path.join(dir, 'readalong', '.state.json'), 'utf8'))
  assert.deepEqual(saved, {
    enabled: true,
    books: { a: { status: 'ready', title: 'A' } },
    data: {},
  })
})

test('only an admin can add it', async () => {
  const ask = async (ctx) => {
    let status
    const res = { writeHead: (s) => (status = s), setHeader() {}, end() {} }
    await handlePlugins(
      { method: 'POST', headers: {} },
      res,
      new URL('http://x/hs/plugins/read-along/add'),
      ctx,
    )
    return status
  }
  assert.equal(await ask(null), 401)
  assert.equal(await ask({ role: 'user' }), 403)
})

test('the language of a book picks its speech model', () => {
  for (const lang of ['en', 'en-US', 'eng', 'English', ' EN_gb ']) {
    assert.deepEqual(modelArgs(modelFor(lang)), ['--model', 'quartznet15x5', '--language', 'en'])
  }
  for (const lang of ['de', 'enm', 'German', '']) assert.equal(modelFor(lang), null)
})

test('the settings decide which books are matched, and changed ones are kept up to date', () => {
  const b = (id, more) => ({ id, ebookFormat: 'epub', updatedAt: 1, addedAt: 10, ...more })
  const audiobooks = [
    b('old'),
    b('new', { addedAt: 200 }),
    b('heard'),
    b('pdf', { ebookFormat: 'pdf' }),
    b('changed', { updatedAt: 2 }),
  ]
  const books = { changed: { status: 'ready', updatedAt: 1 } }
  const pick = (settings, data = {}) =>
    pickReadAlong({ audiobooks, recent: ['heard'] }, { books, data }, settings).map((x) => x.id)
  const none = { all: false, listening: false, future: false }
  assert.deepEqual(pick({ ...none, all: true }), ['heard', 'old', 'new', 'changed'])
  assert.deepEqual(pick(none), ['changed'])
  assert.deepEqual(pick({ ...none, listening: true }), ['heard', 'changed'])
  assert.deepEqual(pick({ ...none, future: true }, { futureSince: 150 }), ['new', 'changed'])
})

test('settings: every book by default, and the processor limit is checked', async () => {
  assert.equal(readAlongSettings.of(await state.get()).all, true)
  await readAlongSettings.change({ all: false, processor: 'half', atOnce: 3 })
  await readAlongSettings.change({ processor: 'loads' })
  const now = readAlongSettings.of(await state.get())
  assert.equal(now.processor, 'half')
  assert.equal(now.all, false)
  assert.equal('atOnce' in now, false)
})

test('the list of processor cores is read whatever shape it has', () => {
  assert.deepEqual(
    allowedCores('Name:\tx\nCpus_allowed_list:\t0-3,8,10-11\n'),
    [0, 1, 2, 3, 8, 10, 11],
  )
  assert.deepEqual(allowedCores(''), [0])
})
