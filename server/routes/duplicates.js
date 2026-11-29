// Duplicate-book cleanup and HearthShelf's own user permissions.
//
//   GET  /hs/duplicates          -> { available, canCleanUp, groups }
//   POST /hs/duplicates/cleanup  -> { removed, kept, failed, movedPlaces, movedBookmarks }
//   GET  /hs/permissions         -> { catalog, mine, grants? }   (grants: admins only)
//   PUT  /hs/permissions/:userId { permission, granted } -> { userId, permissions } (admins only)
//
// Cleanup is allowed for admins/root and for users granted 'cleanDuplicates'. It
// runs with the service account, so the caller needs no ABS "delete" permission
// (see lib/duplicateCleanup.js for why). `available` is false on a box with no
// service account (a slim image never given an admin credential); the apps then
// say cleanup needs one instead of showing a button that cannot work.

import { json, readBody } from '../lib/http.js'
import { isAdmin } from '../lib/context.js'
import {
  HS_PERMISSIONS,
  getUserPermissions,
  hasPermission,
  isKnownPermission,
  listGrants,
  setPermission,
} from '../lib/hsPermissions.js'
import {
  cleanUpDuplicates,
  describeGroups,
  findAllDuplicates,
  getAdminCredential,
} from '../lib/duplicateCleanup.js'

// A whole-library read is not free on a big library; the apps ask on page open.
const GROUPS_TTL_MS = 60_000
let cache = { at: 0, groups: null }

async function currentGroups(adminToken, fresh) {
  if (!fresh && cache.groups && Date.now() - cache.at < GROUPS_TTL_MS) return cache.groups
  const groups = describeGroups(await findAllDuplicates(adminToken))
  cache = { at: Date.now(), groups }
  return groups
}

export async function handleDuplicates(req, res, url, ctx) {
  const p = url.pathname
  if (p !== '/hs/duplicates' && p !== '/hs/duplicates/cleanup' && !p.startsWith('/hs/permissions')) {
    return false
  }
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)
  if (ctx.appDenied) return (json(res, 403, { error: ctx.appDenied }), true)

  if (p === '/hs/duplicates' && req.method === 'GET') {
    const canCleanUp = await hasPermission(ctx, 'cleanDuplicates')
    // Listeners never need the list: their apps already hide the extra copy.
    if (!canCleanUp) return (json(res, 200, { available: true, canCleanUp: false, groups: [] }), true)
    const adminToken = await getAdminCredential()
    if (!adminToken) return (json(res, 200, { available: false, canCleanUp, groups: [] }), true)
    try {
      const groups = await currentGroups(adminToken, url.searchParams.get('fresh') === '1')
      return (json(res, 200, { available: true, canCleanUp, groups }), true)
    } catch (err) {
      return (json(res, 502, { error: 'abs_unreachable', detail: err.message }), true)
    }
  }

  if (p === '/hs/duplicates/cleanup' && req.method === 'POST') {
    if (!(await hasPermission(ctx, 'cleanDuplicates'))) {
      return (json(res, 403, { error: 'forbidden' }), true)
    }
    const adminToken = await getAdminCredential()
    if (!adminToken) return (json(res, 503, { error: 'no_service_account' }), true)
    try {
      const result = await cleanUpDuplicates(adminToken, ctx.username || ctx.userId)
      cache = { at: 0, groups: null }
      return (json(res, 200, result), true)
    } catch (err) {
      return (json(res, 502, { error: 'cleanup_failed', detail: err.message }), true)
    }
  }

  if (p === '/hs/permissions' && req.method === 'GET') {
    const mine = isAdmin(ctx)
      ? Object.keys(HS_PERMISSIONS)
      : await getUserPermissions(ctx.serverId, ctx.userId)
    const body = { catalog: HS_PERMISSIONS, mine }
    if (isAdmin(ctx)) body.grants = await listGrants(ctx.serverId)
    return (json(res, 200, body), true)
  }

  const m = p.match(/^\/hs\/permissions\/([^/]+)$/)
  if (m && req.method === 'PUT') {
    if (!isAdmin(ctx)) return (json(res, 403, { error: 'forbidden' }), true)
    let body
    try {
      body = JSON.parse((await readBody(req)) || '{}')
    } catch {
      return (json(res, 400, { error: 'invalid_body' }), true)
    }
    const permission = String(body?.permission || '')
    if (!isKnownPermission(permission)) return (json(res, 400, { error: 'unknown_permission' }), true)
    const userId = decodeURIComponent(m[1])
    const permissions = await setPermission(
      ctx.serverId,
      userId,
      permission,
      Boolean(body?.granted),
      ctx.userId,
    )
    return (json(res, 200, { userId, permissions }), true)
  }

  return (json(res, 405, { error: 'method_not_allowed' }), true)
}
