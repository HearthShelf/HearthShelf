import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClient } from '@libsql/client'

// A throwaway hearthshelf.db plus a small fake ABS database: reader "u1" has
// finished 3 books of Series A (resolved against Audible), 3 of Series B (not
// resolved, so it cannot be followed), and 2 of Series C (below the threshold).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-seriessuggest-'))
process.env.QG_DATA_DIR = dir
const absPath = path.join(dir, 'absdatabase.sqlite')
process.env.HS_ABS_DB_PATH = absPath

const abs = createClient({ url: `file:${absPath}` })
await abs.batch(
  [
    `CREATE TABLE users (id TEXT PRIMARY KEY, type TEXT, isActive INTEGER, username TEXT)`,
    `CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, asin TEXT)`,
    `CREATE TABLE series (id TEXT PRIMARY KEY, name TEXT)`,
    `CREATE TABLE bookSeries (id TEXT, bookId TEXT, seriesId TEXT, sequence TEXT)`,
    `CREATE TABLE authors (id TEXT PRIMARY KEY, name TEXT)`,
    `CREATE TABLE bookAuthors (id TEXT, bookId TEXT, authorId TEXT)`,
    `CREATE TABLE mediaProgresses (id TEXT, userId TEXT, mediaItemId TEXT, mediaItemType TEXT,
     isFinished INTEGER, finishedAt TEXT)`,
    `INSERT INTO users VALUES ('u1', 'user', 1, 'reader')`,
    `INSERT INTO series VALUES ('sA', 'Series A'), ('sB', 'Series B'), ('sC', 'Series C')`,
    `INSERT INTO authors VALUES ('a1', 'Ann Author')`,
  ],
  'write',
)
let n = 0
for (const [series, count] of [
  ['sA', 3],
  ['sB', 3],
  ['sC', 2],
]) {
  for (let i = 1; i <= count; i++) {
    const id = `${series}-b${i}`
    n++
    await abs.batch(
      [
        { sql: `INSERT INTO books VALUES (?, ?, ?)`, args: [id, id, `ASIN${n}`] },
        {
          sql: `INSERT INTO bookSeries VALUES (?, ?, ?, ?)`,
          args: [`bs${n}`, id, series, String(i)],
        },
        { sql: `INSERT INTO bookAuthors VALUES (?, ?, 'a1')`, args: [`ba${n}`, id] },
        {
          sql: `INSERT INTO mediaProgresses VALUES (?, 'u1', ?, 'book', 1, '2026-11-01')`,
          args: [`mp${n}`, id],
        },
      ],
      'write',
    )
  }
}
abs.close()

const { db, initDb, getServerId } = await import('../db.js')
await initDb()
const serverId = await getServerId()
const { saveSeriesRoster } = await import('../lib/seriesRosterStore.js')
await saveSeriesRoster({
  seriesId: 'sA',
  name: 'Series A',
  seriesAsin: 'SERA',
  seriesTitle: 'Series A',
  books: [
    { asin: 'X1', title: 'sA-b1', sequence: '1', owned: true, coverArtUrl: 'https://img/1.jpg' },
    { asin: 'X3', title: 'sA-b3', sequence: '3', owned: true, coverArtUrl: 'https://img/3.jpg' },
  ],
})
const { listSeriesSuggestions, dismissSeriesSuggestion, sendSeriesSuggestions } =
  await import('../lib/seriesSuggestions.js')
const { saveSubscription, deleteSubscription } = await import('../lib/subscriptionsStore.js')
const { onSeriesFollowed } = await import('../lib/seriesSuggestions.js')

async function trayRows() {
  const r = await db.execute({
    sql: `SELECT entity_id FROM notifications WHERE user_id = 'u1' AND kind = 'seriesSuggest'`,
  })
  return r.rows.map((x) => String(x.entity_id))
}

test('suggests only resolved series with 3+ finished books', async () => {
  const list = await listSeriesSuggestions(serverId, 'u1')
  assert.deepEqual(
    list.map((s) => s.absSeriesId),
    ['sA'],
  )
  assert.equal(list[0].seriesAsin, 'SERA')
  assert.equal(list[0].finishedCount, 3)
  assert.equal(list[0].author, 'Ann Author')
  assert.equal(list[0].coverArtUrl, 'https://img/3.jpg')
})

test('the daily pass sends one tray row, and never the same series twice', async () => {
  assert.equal(await sendSeriesSuggestions(serverId), 1)
  assert.deepEqual(await trayRows(), ['sA'])
  // Still unanswered: nothing new.
  assert.equal(await sendSeriesSuggestions(serverId), 0)
  // Cleared without an answer: still not re-sent.
  await db.execute(`DELETE FROM notifications WHERE kind = 'seriesSuggest'`)
  assert.equal(await sendSeriesSuggestions(serverId), 0)
  // ...but it stays listed under Recommendations.
  assert.equal((await listSeriesSuggestions(serverId, 'u1')).length, 1)
})

test('following the series removes the suggestion and its tray row', async () => {
  await db.execute({
    sql: `INSERT INTO notifications (id, server_id, user_id, kind, entity_id, title, body, data_json, created_at)
          VALUES ('n1', ?, 'u1', 'seriesSuggest', 'sA', 't', 'b', '{"seriesAsin":"SERA"}', 1)`,
    args: [serverId],
  })
  const sub = {
    id: 'f1',
    kind: 'series',
    seriesAsin: 'sera',
    title: 'Series A',
    createdAt: Date.now(),
  }
  await saveSubscription(serverId, 'u1', sub)
  await onSeriesFollowed(serverId, 'u1', sub)
  assert.deepEqual(await listSeriesSuggestions(serverId, 'u1'), [])
  assert.deepEqual(await trayRows(), [])
  await deleteSubscription(serverId, 'u1', 'f1')
  assert.equal((await listSeriesSuggestions(serverId, 'u1')).length, 1)
})

test('saying no removes it everywhere for good', async () => {
  await db.execute({
    sql: `INSERT INTO notifications (id, server_id, user_id, kind, entity_id, title, body, data_json, created_at)
          VALUES ('n2', ?, 'u1', 'seriesSuggest', 'sA', 't', 'b', '{}', 1)`,
    args: [serverId],
  })
  await dismissSeriesSuggestion(serverId, 'u1', 'sA')
  assert.deepEqual(await listSeriesSuggestions(serverId, 'u1'), [])
  assert.deepEqual(await trayRows(), [])
  assert.equal(await sendSeriesSuggestions(serverId), 0)
})

test('a followed book counts as owned by title when the library copy has no ASIN', async () => {
  const { loadOwnedLookup } = await import('../lib/ownedLookup.js')
  const owns = await loadOwnedLookup()
  // sA-b2 is in the fake library with ASIN "ASIN2"; follow a different edition's
  // ASIN but the same title and author.
  assert.equal(owns.has({ asin: 'OTHER-EDITION', title: 'sA-b2', author: 'Ann Author' }), true)
  assert.equal(owns.hasAsin('OTHER-EDITION'), false)
  // Roster entry owned by the series matching, under an ASIN the library lacks.
  assert.equal(owns.has({ asin: 'x3', title: 'Unrelated', author: 'Nobody' }), true)
  assert.equal(owns.has({ asin: 'NOPE', title: 'Not here', author: 'Nobody' }), false)
})
