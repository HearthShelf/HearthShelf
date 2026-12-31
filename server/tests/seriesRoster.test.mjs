import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-roster-'))
process.env.QG_DATA_DIR = dir
process.env.HS_ABS_DB_PATH = path.join(dir, 'absdatabase.sqlite')
process.env.HS_JOB_SERIES_PACING_MS = '0'
delete process.env.HS_DB_URL

const abs = new DatabaseSync(process.env.HS_ABS_DB_PATH)
abs.exec(`
  CREATE TABLE series (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, asin TEXT);
  CREATE TABLE bookSeries (bookId TEXT, seriesId TEXT, sequence TEXT);
  CREATE TABLE authors (id TEXT PRIMARY KEY, name TEXT);
  CREATE TABLE bookAuthors (bookId TEXT, authorId TEXT);
`)
for (let n = 1; n <= 7; n++) {
  abs.exec(`INSERT INTO series VALUES ('s${n}', 'Series ${n}');
    INSERT INTO books VALUES ('b${n}', 'Book ${n}', 'A${n}');
    INSERT INTO bookSeries VALUES ('b${n}', 's${n}', '1');`)
}
abs.close()

const { initDb } = await import('../db.js')
const { runSeriesRoster } = await import('../jobs/seriesRoster.js')
const { getSeriesRosterById } = await import('../lib/seriesRosterStore.js')
await initDb()

const logger = { info() {}, warn() {}, progress() {} }
const ok = (body) => ({ ok: true, status: 200, json: async () => body })

// Audible as it answers when healthy: one series product per name, one book each.
function audible(url) {
  const u = new URL(url)
  const n = (u.searchParams.get('keywords') ?? u.pathname + u.searchParams.get('asins')).match(
    /\d+(?!.*\d)/,
  )[0]
  if (u.pathname.endsWith(`/SA${n}`)) {
    return ok({
      product: {
        relationships: [{ relationship_to_product: 'child', asin: `A${n}`, sequence: '1' }],
      },
    })
  }
  return ok({
    products: [
      {
        asin: `A${n}`,
        title: `Book ${n}`,
        series: [{ asin: `SA${n}`, title: `Series ${n}`, sequence: '1' }],
      },
    ],
  })
}

test('an Audible outage keeps every saved series list', async (t) => {
  const real = globalThis.fetch
  t.after(() => (globalThis.fetch = real))

  globalThis.fetch = async (url) => audible(url)
  assert.match(await runSeriesRoster(logger), /^Resolved 7, unresolved 0 of 7 series/)

  let calls = 0
  globalThis.fetch = async () => {
    calls++
    throw new TypeError('fetch failed')
  }
  await assert.rejects(runSeriesRoster(logger), /did not answer 5 times in a row/)
  assert.equal(calls, 5)

  globalThis.fetch = async () => ({ ok: false, status: 503 })
  await assert.rejects(runSeriesRoster(logger), /kept the saved lists/)

  for (let n = 1; n <= 7; n++) {
    const roster = await getSeriesRosterById(`s${n}`)
    assert.equal(roster.seriesAsin, `SA${n}`)
    assert.equal(roster.books.length, 1)
  }
})

test('one failed lookup is skipped and the rest still update', async (t) => {
  const real = globalThis.fetch
  t.after(() => (globalThis.fetch = real))
  globalThis.fetch = async (url) => {
    if (String(url).includes('Series+3')) throw new TypeError('fetch failed')
    return audible(url)
  }
  assert.match(await runSeriesRoster(logger), /^Resolved 6, .*could not check 1/)
  assert.equal((await getSeriesRosterById('s3')).seriesAsin, 'SA3')
})

test('a series Audible really does not have is still cleared', async (t) => {
  const real = globalThis.fetch
  t.after(() => (globalThis.fetch = real))
  globalThis.fetch = async () => ok({ products: [], total_results: 0 })
  assert.match(await runSeriesRoster(logger), /^Resolved 0, unresolved 7/)
  assert.equal((await getSeriesRosterById('s1')).seriesAsin, null)
})
