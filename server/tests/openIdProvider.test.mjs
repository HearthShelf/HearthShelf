import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.QG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-openid-'))
process.env.ABS_SERVER_URL = 'http://abs.test'
delete process.env.HS_DB_URL

const { initDb } = await import('../db.js')
const { setHostedConfig } = await import('../lib/hosted.js')
const { isHearthShelfIssuer, openIdIsHearthShelf } = await import('../lib/openIdProvider.js')
await initDb()

test("only HearthShelf's own sign-in service counts as HearthShelf", () => {
  assert.equal(isHearthShelfIssuer('https://clerk.hearthshelf.com'), true)
  assert.equal(isHearthShelfIssuer('https://clerk.hearthshelf.com/'), true)
  assert.equal(isHearthShelfIssuer('https://auth.example.com/clerk.hearthshelf.com'), false)
  assert.equal(isHearthShelfIssuer('https://clerk.hearthshelf.com.example.com'), false)
  assert.equal(isHearthShelfIssuer('https://1-2-3-4.abc.d.hearthshelf.com:9443'), false)
  assert.equal(isHearthShelfIssuer(null), false)
  assert.equal(isHearthShelfIssuer(''), false)
})

test('an unanswered check never hides a button, and is asked again', async (t) => {
  const real = globalThis.fetch
  t.after(() => (globalThis.fetch = real))
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    throw new TypeError('fetch failed')
  }
  assert.equal(await openIdIsHearthShelf(), false, 'no admin credential')
  assert.equal(calls, 0)

  await setHostedConfig({ absAdminToken: 'key' })
  assert.equal(await openIdIsHearthShelf(), false, 'ABS is down')

  globalThis.fetch = async (url, init) => {
    calls++
    assert.equal(url, 'http://abs.test/api/auth-settings')
    assert.equal(init.headers.Authorization, 'Bearer key')
    return {
      ok: true,
      json: async () => ({ authOpenIDIssuerURL: 'https://clerk.hearthshelf.com' }),
    }
  }
  assert.equal(await openIdIsHearthShelf(), true)
  assert.equal(await openIdIsHearthShelf(), true)
  assert.equal(calls, 2, 'a real answer is remembered')
})
