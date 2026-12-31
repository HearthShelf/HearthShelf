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
const { removeLegacyOpenId, waitForAbs } = await import('../lib/legacyOpenId.js')
await initDb()

// A stand-in ABS holding `settings`; records what is written to it.
function fakeAbs(t, settings) {
  const real = globalThis.fetch
  t.after(() => (globalThis.fetch = real))
  const patches = []
  globalThis.fetch = async (url, init = {}) => {
    if (url.endsWith('/api/me'))
      return { ok: true, json: async () => ({ id: 'root', type: 'root' }) }
    assert.equal(url, 'http://abs.test/api/auth-settings')
    if (init.method === 'PATCH') patches.push(JSON.parse(init.body))
    return { ok: true, json: async () => settings }
  }
  return patches
}
const legacy = {
  authActiveAuthMethods: ['local', 'openid'],
  authOpenIDIssuerURL: 'https://clerk.hearthshelf.com',
}

test('an unpaired server is left alone', async (t) => {
  const patches = fakeAbs(t, legacy)
  assert.equal(await removeLegacyOpenId(), false)
  assert.equal(patches.length, 0)
})

test('the leftover HearthShelf provider is removed', async (t) => {
  await setHostedConfig({
    issuer: 'https://api.test',
    jwksUrl: 'https://api.test/jwks',
    absAdminToken: 'key',
  })
  const patches = fakeAbs(t, legacy)
  assert.equal(await removeLegacyOpenId(), true)
  assert.deepEqual(patches[0].authActiveAuthMethods, ['local'])
  assert.equal(patches[0].authOpenIDIssuerURL, null)
  assert.equal(patches[0].authOpenIDClientSecret, null)
})

test('a server with only OpenID on gets passwords back, not a dead end', async (t) => {
  const patches = fakeAbs(t, { ...legacy, authActiveAuthMethods: ['openid'] })
  assert.equal(await removeLegacyOpenId(), true)
  assert.deepEqual(patches[0].authActiveAuthMethods, ['local'])
})

test("an admin's own provider is never touched", async (t) => {
  for (const issuer of [
    'https://auth.example.com/application/o/audiobookshelf/',
    'https://clerk.hearthshelf.com.example.com',
    'https://auth.example.com/clerk.hearthshelf.com',
    'https://1-2-3-4.abc.d.hearthshelf.com:9443',
    null,
  ]) {
    const patches = fakeAbs(t, { ...legacy, authOpenIDIssuerURL: issuer })
    assert.equal(await removeLegacyOpenId(), false)
    assert.equal(patches.length, 0)
  }
})

test('waits for ABS to answer, and gives up quietly', async (t) => {
  const real = globalThis.fetch
  t.after(() => (globalThis.fetch = real))
  let calls = 0
  globalThis.fetch = async () => {
    if (++calls < 3) throw new TypeError('fetch failed')
    return { ok: true }
  }
  assert.equal(await waitForAbs({ tries: 5, delayMs: 1 }), true)
  assert.equal(calls, 3)
  globalThis.fetch = async () => ({ ok: false })
  assert.equal(await waitForAbs({ tries: 2, delayMs: 1 }), false)
})
