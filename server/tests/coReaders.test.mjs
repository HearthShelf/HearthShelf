import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-coreaders-'))
const absPath = path.join(dir, 'absdatabase.sqlite')
process.env.QG_DATA_DIR = fs.mkdirSync(path.join(dir, 'data'), { recursive: true })
process.env.HS_ABS_DB_PATH = absPath

const DAY = 24 * 60 * 60 * 1000
const ago = (ms) => new Date(Date.now() - ms).toISOString()

// Only the columns getBookReaders reads, in ABS's own shapes.
const abs = new DatabaseSync(absPath)
abs.exec(`
  CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, type TEXT, isActive INTEGER);
  CREATE TABLE libraryItems (id TEXT PRIMARY KEY, mediaId TEXT, mediaType TEXT);
  CREATE TABLE mediaProgresses (
    id TEXT PRIMARY KEY, userId TEXT, mediaItemId TEXT, mediaItemType TEXT,
    currentTime REAL, duration REAL, isFinished INTEGER, finishedAt TEXT, updatedAt TEXT
  );
  INSERT INTO libraryItems VALUES ('li_book', 'b_1', 'book'), ('li_other', 'b_2', 'book');
  INSERT INTO users VALUES
    ('u_far', 'far', 'user', 1),
    ('u_near', 'near', 'user', 1),
    ('u_done', 'done', 'user', 1),
    ('u_zero', 'zero', 'user', 1),
    ('u_stale', 'stale', 'user', 1),
    ('u_guest', 'guest', 'guest', 1),
    ('u_off', 'off', 'user', 0),
    ('u_else', 'else', 'user', 1),
    ('u_oldfinish', 'oldfinish', 'user', 1),
    ('u_nofinishdate', 'nofinishdate', 'user', 1),
    ('u_nodates', 'nodates', 'user', 1);
`)
const progress = abs.prepare('INSERT INTO mediaProgresses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
progress.run('p1', 'u_far', 'b_1', 'book', 900, 1000, 0, null, ago(DAY))
progress.run('p2', 'u_near', 'b_1', 'book', 100, 1000, null, null, ago(2 * DAY))
progress.run('p3', 'u_done', 'b_1', 'book', 1000, 1000, 1, ago(3 * DAY), ago(DAY))
progress.run('p4', 'u_zero', 'b_1', 'book', 0, 1000, 0, null, ago(DAY))
progress.run('p5', 'u_stale', 'b_1', 'book', 500, 1000, 0, null, ago(60 * DAY))
progress.run('p6', 'u_guest', 'b_1', 'book', 500, 1000, 0, null, ago(DAY))
progress.run('p7', 'u_off', 'b_1', 'book', 500, 1000, 0, null, ago(DAY))
progress.run('p8', 'u_else', 'b_2', 'book', 500, 1000, 0, null, ago(DAY))
// Finished long ago: still counts, unlike someone who paused long ago (p5).
progress.run('p9', 'u_oldfinish', 'b_1', 'book', 1000, 1000, 1, ago(200 * DAY), ago(200 * DAY))
// No finish date stored: fall back to when the row last moved.
progress.run('p10', 'u_nofinishdate', 'b_1', 'book', 1000, 1000, 1, null, ago(5 * DAY))
// No dates at all: listed, but last.
progress.run('p11', 'u_nodates', 'b_1', 'book', 1000, 1000, 1, null, null)
abs.close()

const { getBookReaders } = await import('../lib/absdb.js')

test('lists people reading lately first, then everyone who finished', async () => {
  const readers = await getBookReaders('li_book')
  assert.deepEqual(
    readers.map((r) => r.userId),
    ['u_far', 'u_near', 'u_done', 'u_nofinishdate', 'u_oldfinish', 'u_nodates'],
  )
  assert.deepEqual(
    readers.map((r) => r.isFinished),
    [false, false, true, true, true, true],
  )
  assert.equal(readers[0].username, 'far')
  assert.equal(readers[0].currentTime, 900)
  assert.equal(readers[0].duration, 1000)
})

test('a wider window brings back someone who paused weeks ago', async () => {
  const readers = await getBookReaders('li_book', 90 * DAY)
  assert.deepEqual(
    readers.map((r) => r.userId),
    ['u_far', 'u_stale', 'u_near', 'u_done', 'u_nofinishdate', 'u_oldfinish', 'u_nodates'],
  )
})

test('an unknown or missing item has no readers', async () => {
  assert.deepEqual(await getBookReaders('li_missing'), [])
  assert.deepEqual(await getBookReaders(''), [])
})
