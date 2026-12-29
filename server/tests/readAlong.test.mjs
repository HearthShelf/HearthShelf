import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hs-readalong-'))
process.env.QG_DATA_DIR = dir
const { saveReadAlong, loadReadAlong } = await import('../lib/readAlongStore.js')
const { readAlongState } = await import('../lib/readAlongState.js')
const { handleReadAlong } = await import('../routes/readAlong.js')
test.after(() => fs.rm(dir, { recursive: true, force: true }))

const timings = {
  version: 1,
  durationSec: 60,
  docs: [{ href: 'a.html', chars: 20, s: [0, 8, 0, 900, 8, 12, 900, 1500] }],
}
const source = { ebookIno: '7', ebookSize: 100, durationSec: 60 }
const book = (over = {}) => ({
  id: 'book1',
  media: {
    duration: 60.4,
    ebookFile: { ino: '7', ebookFormat: 'epub', metadata: { size: 100 } },
    ...over,
  },
})

async function ask(item, { status = 200, id = 'book1', ctx = {} } = {}) {
  const abs = http.createServer((req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(item))
  })
  await new Promise((r) => abs.listen(0, r))
  const hs = http.createServer(async (req, res) => {
    const c = ctx && { absUrl: `http://127.0.0.1:${abs.address().port}`, absToken: 't', ...ctx }
    await handleReadAlong(req, res, new URL(req.url, 'http://x'), c)
  })
  await new Promise((r) => hs.listen(0, r))
  const r = await fetch(`http://127.0.0.1:${hs.address().port}/hs/readalong${id && `/${id}`}`)
  const body = await r.json()
  abs.close()
  hs.close()
  return { status: r.status, body }
}

test('serves timings for the book they were made from', async () => {
  await saveReadAlong('book1', source, timings)
  assert.deepEqual(await ask(book()), { status: 200, body: { available: true, timings } })
})
test('a replaced ebook or different recording is not served', async () => {
  const newEbook = book({ ebookFile: { ino: '8', ebookFormat: 'epub', metadata: { size: 100 } } })
  assert.equal((await ask(newEbook)).body.reason, 'book_changed')
  assert.equal((await ask(book({ duration: 90 }))).body.reason, 'book_changed')
})
test('a book without timings says so', async () => {
  assert.deepEqual((await ask(book(), { id: 'other' })).body, { available: false, reason: 'none' })
})
test('library permissions and sign-in still apply', async () => {
  assert.equal((await ask({}, { status: 403 })).status, 403)
  assert.equal((await ask(book(), { ctx: null })).status, 401)
})
test('malformed timings are refused, damaged files ignored', async () => {
  const bad = { ...timings, docs: [{ href: 'a.html', chars: 5, s: [0, 8, 0, 900] }] }
  await assert.rejects(saveReadAlong('book2', source, bad))
  await assert.rejects(saveReadAlong('../x', source, timings))
  await fs.writeFile(path.join(dir, 'readalong', 'book3.json'), '{"source":')
  assert.equal(await loadReadAlong('book3'), null)
})
test('anyone signed in can ask which books follow their audio', async () => {
  await readAlongState.setBook('book1', { status: 'ready', title: 'A' })
  await readAlongState.setBook('book2', { status: 'failed', title: 'B' })
  assert.deepEqual(await ask(book(), { id: '' }), { status: 200, body: { items: ['book1'] } })
  assert.equal((await ask(book(), { id: '', ctx: null })).status, 401)
})
