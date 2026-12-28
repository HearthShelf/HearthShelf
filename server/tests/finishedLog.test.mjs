import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-finished-'))
process.env.QG_DATA_DIR = path.join(dir, 'data')
fs.mkdirSync(process.env.QG_DATA_DIR)
process.env.HS_ABS_DB_PATH = path.join(dir, 'absdatabase.sqlite')

const abs = new DatabaseSync(process.env.HS_ABS_DB_PATH)
abs.exec(`
  CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, type TEXT, isActive INTEGER);
  CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, duration REAL, narrators TEXT);
  CREATE TABLE libraryItems (id TEXT PRIMARY KEY, mediaId TEXT, mediaType TEXT);
  CREATE TABLE authors (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE bookAuthors (bookId TEXT, authorId TEXT);
  CREATE TABLE bookSeries (bookId TEXT, seriesId TEXT, sequence TEXT);
  CREATE TABLE playbackSessions (userId TEXT, mediaItemId TEXT, mediaItemType TEXT,
    timeListening REAL, date TEXT, updatedAt TEXT);
  CREATE TABLE mediaProgresses (id TEXT PRIMARY KEY, userId TEXT, mediaItemId TEXT,
    mediaItemType TEXT, isFinished INTEGER, finishedAt TEXT, duration REAL);
  INSERT INTO users VALUES ('u1', 'me', 'user', 1), ('u2', 'friend', 'user', 1);
  INSERT INTO authors VALUES ('a1', 'Ann Author'), ('a2', 'Bo Writer');
`)
const book = (id, title, author, seq, hours, finishedAt, { gone = false } = {}) => {
  if (!gone) {
    abs.prepare('INSERT INTO books VALUES (?, ?, ?, ?)').run(id, title, hours * 3600, '[]')
    abs.prepare('INSERT INTO libraryItems VALUES (?, ?, ?)').run(`li_${id}`, id, 'book')
    abs.prepare('INSERT INTO bookAuthors VALUES (?, ?)').run(id, author)
    if (seq) abs.prepare('INSERT INTO bookSeries VALUES (?, ?, ?)').run(id, 's', seq)
  }
  abs
    .prepare("INSERT INTO mediaProgresses VALUES (?, 'u1', ?, 'book', ?, ?, 3600)")
    .run(`p_${id}`, id, finishedAt ? 1 : 0, finishedAt)
}
const at = (day) => `${day} 12:00:00.000 +00:00`
book('zebra', 'Zebra', 'a1', null, 5, at('2026-03-01'))
book('apple', 'The Apple', 'a2', null, 9, at('2026-05-01'))
book('dup1', 'Twice Told (Unabridged)', 'a1', null, 7, at('2026-02-01'))
book('dup2', 'Twice told', 'a1', null, 7, at('2026-06-01'))
book('v1', 'Same Name', 'a2', '1', 4, at('2025-01-01'))
book('v2', 'Same Name', 'a2', '2', 4, at('2025-02-01'))
book('gone', 'Gone', 'a1', null, 1, at('2025-03-01'), { gone: true })
book('lost', 'Reopened', 'a1', null, 3, at('2026-04-01'))

// Stand-in for ABS's /api/me/progress, with the rules that matter here.
const calls = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const id = req.url.split('/').pop()
    calls.push([req.method, id, req.headers.authorization])
    if (req.method === 'DELETE') {
      abs.prepare('DELETE FROM mediaProgresses WHERE id = ?').run(id)
    } else {
      const p = JSON.parse(body)
      const when = p.finishedAt ? new Date(p.finishedAt).toISOString().replace('T', ' ') : null
      abs
        .prepare(
          `UPDATE mediaProgresses SET isFinished = ?, finishedAt = ? WHERE userId = 'u1' AND mediaItemId = ?`,
        )
        .run(p.isFinished ? 1 : 0, p.isFinished ? when : null, id.replace('li_', ''))
    }
    res.end('OK')
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))

const { initDb } = await import('../db.js')
await initDb?.()
const { handleCompletions } = await import('../routes/completions.js')
const absdb = await import('../lib/absdb.js')
const { runStatsSnapshot } = await import('../jobs/statsSnapshot.js')
const { getHistoryForUser } = await import('../lib/statsHistoryStore.js')

const ctx = { userId: 'u1', absToken: 'tok', absUrl: `http://127.0.0.1:${server.address().port}` }
async function call(method, query, body) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
  req.method = method
  req.headers = {}
  let status = 0
  let out = ''
  const res = {
    headersSent: false,
    setHeader() {},
    writeHead(s) {
      status = s
      return this
    },
    end(b) {
      out = b
    },
  }
  await handleCompletions(req, res, new URL(`http://x/hs/completions${query}`), ctx)
  return { status: status || res.statusCode, ...JSON.parse(String(out)) }
}
const list = (q) => call('GET', `?limit=100&${q}`)
const fix = (mediaItemId, body) => call('PATCH', '', { mediaItemId, ...body })
const ids = (r) => r.rows.map((x) => x.mediaItemId)
const quiet = { info() {}, warn() {}, progress() {} }

/** The number on the Stats page has to be the number of rows behind it. */
async function assertMatchesStats() {
  const everything = await list('view=counted')
  assert.equal(everything.total, await absdb.getFinishedCountForUser('u1'))
  assert.equal(everything.total, (await absdb.getUserCompareStats('u1')).booksFinished)
  const mine = (await absdb.getLeaderboard()).find((e) => e.userId === 'u1')
  assert.equal(everything.total, mine?.booksFinished ?? 0)
  const year = await list('view=counted&year=2026')
  assert.equal(year.total, await absdb.getFinishedCountForUser('u1', '2026-01-01'))
  return everything.total
}

test.after(() => {
  server.close()
  abs.close()
})

test('lists exactly the books Stats counts, sorted by date, title or length', async () => {
  await runStatsSnapshot(quiet)
  assert.equal(await assertMatchesStats(), 8)
  assert.deepEqual(ids(await list('view=counted&year=2026')), [
    'dup2',
    'apple',
    'lost',
    'zebra',
    'dup1',
  ])
  assert.deepEqual(ids(await list('view=counted&year=2026&sort=title')), [
    'apple',
    'lost',
    'dup2',
    'dup1',
    'zebra',
  ])
  assert.equal(ids(await list('view=counted&sort=title&dir=desc'))[0], 'zebra')
  assert.equal(ids(await list('view=counted&sort=length'))[0], 'apple')
  assert.deepEqual((await list('view=counted')).years, [
    { year: 2026, count: 5 },
    { year: 2025, count: 3 },
  ])
})

test('spots a book counted twice, but not two books in a series', async () => {
  const dups = await list('view=duplicates')
  assert.deepEqual(ids(dups), ['dup1', 'dup2'])
  assert.equal(dups.counts.duplicates, 1)
})

test('an older app never gets a book it cannot open', async () => {
  assert.ok((await list('')).rows.every((r) => r.libraryItemId))
})

test('a copy can be left out of the numbers and put back, and stays finished', async () => {
  assert.equal((await fix('dup2', { action: 'uncount' })).ok, true)
  assert.equal(await assertMatchesStats(), 7)
  assert.equal(calls.length, 0)
  const aside = await list('view=uncounted')
  assert.deepEqual(ids(aside), ['dup2'])
  assert.equal(aside.rows[0].stillFinished, true)
  assert.equal(aside.counts.duplicates, 0)
  await fix('dup2', { action: 'count' })
  assert.equal(await assertMatchesStats(), 8)
})

test('"I did not finish this" sticks, even after the nightly job', async () => {
  assert.equal((await fix('dup1', { action: 'unfinish' })).ok, true)
  assert.deepEqual(calls.at(-1), ['PATCH', 'li_dup1', 'Bearer tok'])
  await runStatsSnapshot(quiet)
  assert.equal(await assertMatchesStats(), 7)
  assert.deepEqual(ids(await list('view=uncounted')), [])
  // A book that left the library is removed by its progress row.
  await fix('gone', { completions: 0 })
  assert.deepEqual(calls.at(-1).slice(0, 2), ['DELETE', 'p_gone'])
  assert.equal(await assertMatchesStats(), 6)
})

test('changing a date moves the book without counting it as read again', async () => {
  const when = Date.UTC(2026, 7, 9, 12)
  assert.equal((await fix('v1', { action: 'setDate', finishedAt: when })).ok, true)
  await runStatsSnapshot(quiet)
  await assertMatchesStats()
  const row = (await list('view=counted&year=2026')).rows.find((r) => r.mediaItemId === 'v1')
  assert.equal(row.lastFinishedAt, when)
  assert.equal(row.completions, 1)
  const days = new Map((await getHistoryForUser('u1')).map((d) => [d.date, d.booksFinished]))
  assert.equal(days.get('2026-08-09'), 1)
  assert.equal(days.get('2025-01-01'), 0)
  assert.equal((await fix('v1', { action: 'setDate', finishedAt: Date.now() * 2 })).status, 400)
})

test('a finish lost by opening the book again can be put back on its old date', async () => {
  abs.exec(
    `UPDATE mediaProgresses SET isFinished = 0, finishedAt = NULL WHERE mediaItemId = 'lost'`,
  )
  await absdb.refreshAbsDb()
  const before = await assertMatchesStats()
  const lost = await list('view=uncounted')
  assert.deepEqual(ids(lost), ['lost'])
  assert.equal(lost.rows[0].stillFinished, false)
  await fix('lost', { action: 'refinish' })
  assert.equal(await assertMatchesStats(), before + 1)
  const row = (await list('view=counted')).rows.find((r) => r.mediaItemId === 'lost')
  assert.equal(row.lastFinishedAt, Date.UTC(2026, 3, 1, 12))
})

test("only the caller's own books can be corrected", async () => {
  assert.equal((await fix('nope', { action: 'unfinish' })).status, 404)
  assert.equal((await fix('zebra', { action: 'explode' })).status, 400)
})
