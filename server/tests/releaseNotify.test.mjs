import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.QG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-release-'))
delete process.env.HS_DB_URL

const { isFreshArrival, decideBookPush } = await import('../jobs/releaseNotify.js')
const { absTimestampMs } = await import('../lib/absdb.js')

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 4, 12)
const prefs = {
  types: { release: { availableInLibrary: true, onReleaseDate: true, reminderDaysBefore: 3 } },
}

test('reads the timestamp text the library database stores', () => {
  assert.equal(absTimestampMs('2026-11-24 15:12:51.821 +00:00'), Date.UTC(2026, 10, 24, 15, 12, 51, 821))
  assert.equal(absTimestampMs('2026-11-24 15:12:51 -0600'), Date.UTC(2026, 10, 24, 21, 12, 51))
  assert.equal(absTimestampMs(null), null)
  assert.equal(absTimestampMs('not a date'), null)
})

test('only a recent arrival, after the reader followed it, counts as news', () => {
  const followed = NOW - 30 * DAY
  assert.equal(isFreshArrival(NOW - DAY, followed, NOW), true, 'arrived yesterday')
  assert.equal(isFreshArrival(NOW - 60 * DAY, followed, NOW), false, 'on the shelf for months')
  assert.equal(isFreshArrival(NOW - 2 * DAY, NOW - DAY / 2, NOW), false, 'already there when followed')
  assert.equal(isFreshArrival(null, followed, NOW), false, 'a match with no date proves nothing')
})

test('an owned book that is not a fresh arrival never sends "Ready to listen"', () => {
  const sub = { title: 'The Path of Ascension 6', notified: {} }
  assert.equal(decideBookPush(sub, prefs, true, NOW, false), null)
  assert.equal(decideBookPush(sub, prefs, true, NOW, true)?.signal, 'available')
  assert.equal(
    decideBookPush({ ...sub, notified: { available: NOW } }, prefs, true, NOW, true),
    null,
    'fires once',
  )
})
