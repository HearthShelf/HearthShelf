import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

// A fake ABS with the field-reported pair: one folder, two items, the listener's
// place on the copy ABS marked missing.
const KEEP = '46c0ed19'
const DUP = '822a489e'
const OTHER = 'other-book'
const state = {
  items: [
    { id: KEEP, libraryId: 'lib', folderId: 'f', path: '/audiobooks/A/Spawn World', ino: '650', isMissing: false, addedAt: 1000, media: { metadata: { title: 'Spawn World' } } },
    { id: DUP, libraryId: 'lib', folderId: 'f', path: '/audiobooks/A/Spawn World', ino: '650', isMissing: true, addedAt: 2000, media: { metadata: { title: 'Spawn World' } } },
    { id: OTHER, libraryId: 'lib', folderId: 'f', path: '/audiobooks/A/Other', ino: '777', isMissing: false, addedAt: 500, media: { metadata: { title: 'Other' } } },
  ],
  users: {
    root: { id: 'root', username: 'svc', type: 'root', mediaProgress: [], bookmarks: [] },
    jeremy: {
      id: 'jeremy',
      username: 'jeremy',
      type: 'user',
      mediaProgress: [{ libraryItemId: DUP, currentTime: 4546, duration: 50364, progress: 0.09, isFinished: false, lastUpdate: 5000 }],
      bookmarks: [{ libraryItemId: DUP, time: 100, title: 'Good bit' }],
    },
  },
  keys: {}, // key -> userId
  deletes: [],
  deletedKeys: [],
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

const fake = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const token = (req.headers.authorization || '').slice(7)
  const who = token === 'admin-token' ? 'root' : state.keys[token]
  if (!who) return send(res, 401)
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = raw ? JSON.parse(raw) : {}
  const p = url.pathname
  if (p === '/api/me') return send(res, 200, state.users[who])
  if (p === '/api/libraries') return send(res, 200, { libraries: [{ id: 'lib' }] })
  if (p === '/api/libraries/lib/items') return send(res, 200, { results: state.items })
  if (p === '/api/users') return send(res, 200, { users: Object.values(state.users) })
  const u = p.match(/^\/api\/users\/([^/]+)$/)
  if (u) return send(res, 200, state.users[u[1]])
  if (p === '/api/api-keys' && req.method === 'POST') {
    const key = `key-${body.userId}`
    state.keys[key] = body.userId
    return send(res, 200, { apiKey: { id: `id-${body.userId}`, apiKey: key } })
  }
  if (p.startsWith('/api/api-keys/') && req.method === 'DELETE') {
    state.deletedKeys.push(p.split('/').pop())
    return send(res, 200)
  }
  const prog = p.match(/^\/api\/me\/progress\/([^/]+)$/)
  if (prog && req.method === 'PATCH') {
    const list = state.users[who].mediaProgress
    const row = list.find((r) => r.libraryItemId === prog[1])
    if (row) Object.assign(row, body)
    else list.push({ libraryItemId: prog[1], ...body })
    return res.end('OK')
  }
  const bm = p.match(/^\/api\/me\/item\/([^/]+)\/bookmark$/)
  if (bm && req.method === 'POST') {
    state.users[who].bookmarks.push({ libraryItemId: bm[1], ...body })
    return send(res, 200, {})
  }
  const del = p.match(/^\/api\/items\/([^/]+)$/)
  if (del && req.method === 'DELETE') {
    assert.equal(url.searchParams.get('hard'), null, 'cleanup must never hard-delete')
    state.deletes.push(del[1])
    state.items = state.items.filter((i) => i.id !== del[1])
    return res.end('OK')
  }
  return send(res, 404)
})
await new Promise((r) => fake.listen(0, '127.0.0.1', r))
process.env.ABS_SERVER_URL = `http://127.0.0.1:${fake.address().port}`
process.env.QG_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-dupes-'))
delete process.env.HS_DB_URL

const { cleanUpDuplicates, findAllDuplicates, describeGroups } = await import('../lib/duplicateCleanup.js')
const perms = await import('../lib/hsPermissions.js')

test.after(() => fake.close())

test('finds the pair and keeps the copy the server can still play', async () => {
  const groups = describeGroups(await findAllDuplicates('admin-token'))
  assert.equal(groups.length, 1)
  assert.equal(groups[0].keeper.id, KEEP)
  assert.deepEqual(groups[0].duplicates.map((d) => d.id), [DUP])
  assert.equal('path' in groups[0].keeper, false, 'no folder paths leave the server')
})

test('moves every listener\'s place and bookmarks, then removes only the extra entry', async () => {
  const result = await cleanUpDuplicates('admin-token', 'tester')
  assert.equal(result.removed, 1)
  assert.equal(result.failed.length, 0)
  assert.equal(result.movedPlaces, 1)
  assert.equal(result.movedBookmarks, 1)
  assert.deepEqual(state.deletes, [DUP])
  const kept = state.users.jeremy.mediaProgress.find((r) => r.libraryItemId === KEEP)
  assert.equal(kept.currentTime, 4546)
  assert.ok(state.users.jeremy.bookmarks.some((b) => b.libraryItemId === KEEP && b.time === 100))
  assert.ok(state.deletedKeys.includes('id-jeremy'), 'the minted listener key is deleted after use')
  assert.ok(state.items.some((i) => i.id === OTHER), 'other books are untouched')

  const again = await cleanUpDuplicates('admin-token', 'tester')
  assert.equal(again.removed, 0, 'a second run finds nothing to do')
})

test('a plain user needs the grant; admins always have it; apps never inherit it', async () => {
  const user = { serverId: 'local', userId: 'u1', role: 'user' }
  assert.equal(await perms.hasPermission(user, 'cleanDuplicates'), false)
  await perms.setPermission('local', 'u1', 'cleanDuplicates', true, 'admin')
  assert.equal(await perms.hasPermission(user, 'cleanDuplicates'), true)
  assert.deepEqual(await perms.listGrants('local'), { u1: ['cleanDuplicates'] })
  assert.equal(await perms.hasPermission({ ...user, app: { appId: 'x' } }, 'cleanDuplicates'), false)
  await perms.setPermission('local', 'u1', 'cleanDuplicates', false, 'admin')
  assert.equal(await perms.hasPermission(user, 'cleanDuplicates'), false)
  assert.equal(await perms.hasPermission({ serverId: 'local', userId: 'a', role: 'admin' }, 'cleanDuplicates'), true)
  assert.equal(await perms.hasPermission(user, 'notAThing'), false)
})
