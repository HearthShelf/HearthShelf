// HearthShelf's own per-user permissions (table hs_user_permissions).
//
// ABS has a handful of coarse flags. Some HearthShelf jobs need something
// narrower than any of them: cleaning up a book the server listed twice should
// not require ABS's "delete", which lets a user remove ANY book and, with
// ?hard=1, its files. So HearthShelf grants its own permission and then does the
// work itself with the service account (see lib/duplicateCleanup.js).
//
// Admin and root hold every HearthShelf permission implicitly; rows only ever
// exist for plain users an admin chose to trust with one job.

import { db, initDb } from '../db.js'
import { isAdmin } from './context.js'

/** Every HearthShelf permission, with the words the admin UI shows. */
export const HS_PERMISSIONS = {
  cleanDuplicates: {
    label: 'Clean up duplicate books',
    description:
      "Remove a book's extra entry when the server lists one book twice. Everyone keeps their place, and no files are touched. Does not let them remove other books.",
  },
}

export function isKnownPermission(permission) {
  return Object.prototype.hasOwnProperty.call(HS_PERMISSIONS, permission)
}

/** The permissions a plain user was granted on this server. */
export async function getUserPermissions(serverId, userId) {
  await initDb()
  const r = await db.execute({
    sql: 'SELECT permission FROM hs_user_permissions WHERE server_id = ? AND user_id = ?',
    args: [serverId, String(userId)],
  })
  return r.rows.map((row) => String(row.permission)).filter(isKnownPermission)
}

/** Does the caller hold this permission? Admin and root always do. */
export async function hasPermission(ctx, permission) {
  if (!ctx || !isKnownPermission(permission)) return false
  if (isAdmin(ctx)) return true
  // A third-party app never inherits HearthShelf grants: they are trust an admin
  // placed in a person, not in whatever app that person connected.
  if (ctx.app) return false
  const granted = await getUserPermissions(ctx.serverId, ctx.userId)
  return granted.includes(permission)
}

/** Every grant on this server: { [userId]: permission[] }. */
export async function listGrants(serverId) {
  await initDb()
  const r = await db.execute({
    sql: 'SELECT user_id, permission FROM hs_user_permissions WHERE server_id = ?',
    args: [serverId],
  })
  const out = {}
  for (const row of r.rows) {
    const permission = String(row.permission)
    if (!isKnownPermission(permission)) continue
    const userId = String(row.user_id)
    ;(out[userId] ||= []).push(permission)
  }
  return out
}

export async function setPermission(serverId, userId, permission, granted, grantedBy) {
  await initDb()
  if (granted) {
    await db.execute({
      sql: `INSERT INTO hs_user_permissions (server_id, user_id, permission, granted_by, granted_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (server_id, user_id, permission) DO NOTHING`,
      args: [serverId, String(userId), permission, grantedBy ? String(grantedBy) : null, Date.now()],
    })
  } else {
    await db.execute({
      sql: 'DELETE FROM hs_user_permissions WHERE server_id = ? AND user_id = ? AND permission = ?',
      args: [serverId, String(userId), permission],
    })
  }
  return getUserPermissions(serverId, userId)
}
