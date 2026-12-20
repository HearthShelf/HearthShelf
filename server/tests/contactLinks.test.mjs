// Contact links on member profiles: the box asks the control plane for a
// member's links using the HearthShelf account id it holds from sign-in, and
// any failure degrades to "no links" rather than breaking the profile.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.QG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-contacts-'))

const { db, getServerId } = await import('../db.js')
const { setHostedConfig } = await import('../lib/hosted.js')
const { getContactLinksFor, clearContactLinksCache } = await import('../lib/contactLinks.js')

const serverId = await getServerId()
await setHostedConfig({ issuer: 'https://cp.test/', serverSecret: 'sek' })
await db.execute({
  sql: `INSERT INTO hosted_user_keys (server_id, cp_subject, email, abs_user_id, abs_api_key, created_at)
        VALUES (?, 'acct_1', 'a@b.c', 'abs_1', 'k', 0)`,
  args: [serverId],
})

function fakeFetch(reply, calls) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    if (reply instanceof Error) throw reply
    return { ok: true, json: async () => reply }
  }
}

test('asks for the member by account id and returns cleaned links', async () => {
  clearContactLinksCache()
  const calls = []
  const links = await getContactLinksFor('abs_1', {
    fetchImpl: fakeFetch(
      {
        contacts: {
          acct_1: [
            { kind: 'discord', value: '@Jer' },
            { kind: 'website', value: 'javascript:alert(1)' },
          ],
        },
      },
      calls,
    ),
  })
  assert.deepEqual(links, [{ kind: 'discord', value: 'jer' }])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://cp.test/servers/contacts-for-server')
  assert.deepEqual(calls[0].body, {
    server_id: serverId,
    server_secret: 'sek',
    user_ids: ['acct_1'],
  })
})

test('answers are cached for a while', async () => {
  const calls = []
  await getContactLinksFor('abs_1', { fetchImpl: fakeFetch({ contacts: {} }, calls) })
  assert.equal(calls.length, 0)
})

test('members without a HearthShelf account never call out', async () => {
  clearContactLinksCache()
  const calls = []
  const links = await getContactLinksFor('abs_local', { fetchImpl: fakeFetch({}, calls) })
  assert.deepEqual(links, [])
  assert.equal(calls.length, 0)
})

test('a control-plane failure means no links, not an error', async () => {
  clearContactLinksCache()
  const links = await getContactLinksFor('abs_1', { fetchImpl: fakeFetch(new Error('down'), []) })
  assert.deepEqual(links, [])
})
