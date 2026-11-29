// Find and clean up books ABS listed twice, using the HearthShelf service
// account instead of the caller's own ABS permissions.
//
// WHY: ABS can add one folder as two library items (a full library scan adds
// folders from a list it read minutes earlier, so a folder the watcher added in
// the meantime is added again; the next scan marks one copy missing). Removing
// the extra entry needs ABS's "delete" permission, which also lets a user remove
// any book in the library and, with ?hard=1, its files. That is far more than an
// admin may want to hand out for this one chore, so HearthShelf grants its own
// narrow permission (lib/hsPermissions.js 'cleanDuplicates') and performs the
// cleanup itself with the service account.
//
// WHAT IT DOES, per run:
//   1. Reads every library with the service account (missing items included) and
//      groups items by folder with @hearthshelf/core findDuplicateItems.
//   2. For EVERY listener, moves their place and bookmarks from a duplicate to
//      the copy that stays, writing as that listener through a short-lived key
//      minted for them (the same pattern as jobs/absFinishBackfill.js). Newer
//      progress on the kept copy is never overwritten.
//   3. Re-reads every listener and removes only the copies nobody would lose a
//      place on (core planDuplicateCleanup), with DELETE /api/items/:id.
//
// NEVER add ?hard=1 to the delete. Both entries point at the SAME folder, so a
// hard delete would erase the real book's files. This only removes the extra
// database entry.

import {
  findDuplicateItems,
  planDuplicateCarryOver,
  planDuplicateCleanup,
} from '@hearthshelf/core'
import { getProvisioning } from './provisioning.js'
import { appLog } from './appLog.js'

const ABS_URL = (process.env.ABS_SERVER_URL || 'http://127.0.0.1:13378').replace(/\/$/, '')
const TIMEOUT_MS = 20_000

async function abs(token, path, init = {}) {
  const res = await fetch(`${ABS_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) {
    const err = new Error(`ABS ${init.method || 'GET'} ${path} answered ${res.status}`)
    err.status = res.status
    throw err
  }
  const text = await res.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null // e.g. a bare "OK"
  }
}

async function whoAmI(token) {
  try {
    return await abs(token, '/api/me')
  } catch {
    return null
  }
}

/**
 * A working ABS admin credential: the paired box's self-healing service key, or
 * the all-in-one image's provisioned admin token. Null on a slim box that was
 * never given one - the feature then reports itself unavailable.
 */
export async function getAdminCredential() {
  try {
    const { getServiceToken } = await import('./serviceCredential.js')
    const token = await getServiceToken()
    if (token) return token
  } catch {
    // Fall through to the provisioned token.
  }
  try {
    const { adminToken } = await getProvisioning()
    if (adminToken) {
      const me = await whoAmI(adminToken)
      if (me?.type === 'admin' || me?.type === 'root') return adminToken
    }
  } catch {
    // No provisioning row on this box.
  }
  return null
}

function toCandidate(item) {
  return {
    id: String(item.id),
    libraryId: String(item.libraryId ?? ''),
    folderId: item.folderId ?? null,
    path: item.path ?? null,
    ino: item.ino != null ? String(item.ino) : null,
    isMissing: Boolean(item.isMissing),
    isInvalid: Boolean(item.isInvalid),
    addedAt: typeof item.addedAt === 'number' ? item.addedAt : null,
    title: item.media?.metadata?.title ?? '',
  }
}

/** Every duplicate group across all libraries, read with the service account. */
export async function findAllDuplicates(adminToken) {
  const libs = await abs(adminToken, '/api/libraries')
  const groups = []
  for (const lib of libs?.libraries ?? []) {
    // limit=0 returns the whole library, missing items included, in one call.
    const data = await abs(
      adminToken,
      `/api/libraries/${encodeURIComponent(lib.id)}/items?minified=1&limit=0`,
    )
    const items = (data?.results ?? []).map(toCandidate)
    for (const g of findDuplicateItems(items)) groups.push(g)
  }
  return groups
}

/** The shape the apps render: no paths or inode numbers leave the server. */
export function describeGroups(groups) {
  return groups.map((g) => ({
    libraryId: g.keeper.libraryId,
    keeper: { id: g.keeper.id, title: g.keeper.title || 'Untitled' },
    duplicates: g.duplicates.map((d) => ({ id: d.id, isMissing: Boolean(d.isMissing) })),
  }))
}

async function readListeners(adminToken) {
  const data = await abs(adminToken, '/api/users')
  const users = Array.isArray(data) ? data : data?.users ?? []
  const out = []
  for (const u of users) {
    const detail = await abs(adminToken, `/api/users/${encodeURIComponent(u.id)}`)
    out.push({
      userId: String(u.id),
      username: String(u.username ?? ''),
      progress: detail?.mediaProgress ?? [],
      bookmarks: detail?.bookmarks ?? [],
    })
  }
  return out
}

async function mintUserKey(adminToken, userId) {
  const data = await abs(adminToken, '/api/api-keys', {
    method: 'POST',
    body: JSON.stringify({
      name: `hs-duplicates:${userId}`,
      userId,
      isActive: true,
      // Belt and braces: the key is deleted right after use, and expires anyway.
      expiresIn: 600,
    }),
  })
  const key =
    (typeof data?.apiKey === 'object' ? data.apiKey?.apiKey : data?.apiKey) || data?.key || null
  return typeof key === 'string' && key ? { key, keyId: data?.apiKey?.id ?? null } : null
}

async function deleteKey(adminToken, keyId) {
  if (!keyId) return
  await abs(adminToken, `/api/api-keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' }).catch(
    () => {},
  )
}

/** Move one listener's place and bookmarks for every group. Returns counts. */
async function carryForListener(adminToken, listener, groups) {
  const plans = groups
    .map((g) => planDuplicateCarryOver(g, listener.progress, listener.bookmarks))
    .filter((p) => p.progress || p.bookmarks.length)
  if (!plans.length) return { places: 0, bookmarks: 0, failed: false }

  const minted = await mintUserKey(adminToken, listener.userId).catch(() => null)
  if (!minted) return { places: 0, bookmarks: 0, failed: true }
  let places = 0
  let bookmarks = 0
  let failed = false
  try {
    for (const plan of plans) {
      if (plan.progress) {
        const keeper = listener.progress.find(
          (p) => p.libraryItemId === plan.keeperId && !p.episodeId,
        )
        // ABS resets currentTime to 0 when a finished row is marked unfinished,
        // so un-finish first and then write the place.
        if (keeper?.isFinished && !plan.progress.patch.isFinished) {
          await abs(minted.key, `/api/me/progress/${encodeURIComponent(plan.keeperId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ isFinished: false }),
          })
        }
        await abs(minted.key, `/api/me/progress/${encodeURIComponent(plan.keeperId)}`, {
          method: 'PATCH',
          body: JSON.stringify(plan.progress.patch),
        })
        places++
      }
      for (const b of plan.bookmarks) {
        await abs(minted.key, `/api/me/item/${encodeURIComponent(plan.keeperId)}/bookmark`, {
          method: 'POST',
          body: JSON.stringify(b),
        })
        bookmarks++
      }
    }
  } catch (err) {
    failed = true
    appLog.warn('duplicates', `could not move ${listener.username || listener.userId}'s place: ${err.message}`)
  } finally {
    await deleteKey(adminToken, minted.keyId)
  }
  return { places, bookmarks, failed }
}

let running = null

/**
 * Run the full cleanup. One at a time: a second request while one runs gets the
 * same result rather than racing it.
 */
export function cleanUpDuplicates(adminToken, actor) {
  if (!running) {
    running = runCleanup(adminToken, actor).finally(() => {
      running = null
    })
  }
  return running
}

async function runCleanup(adminToken, actor) {
  const groups = await findAllDuplicates(adminToken)
  const result = { removed: 0, kept: [], failed: [], movedPlaces: 0, movedBookmarks: 0 }
  if (!groups.length) return result

  const before = await readListeners(adminToken)
  for (const listener of before) {
    const moved = await carryForListener(adminToken, listener, groups)
    result.movedPlaces += moved.places
    result.movedBookmarks += moved.bookmarks
  }

  // Judge against what ABS now holds, not what we meant to write: a listener whose
  // move failed still blocks their copy from being removed.
  const after = await readListeners(adminToken)
  const plan = planDuplicateCleanup(groups, after)
  const titleOf = new Map()
  for (const g of groups) for (const d of g.duplicates) titleOf.set(d.id, g.keeper.title || 'Untitled')

  for (const id of plan.remove) {
    try {
      // NEVER ?hard=1 - see the header. This removes only the extra entry.
      await abs(adminToken, `/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' })
      result.removed++
    } catch (err) {
      if (err.status === 404) {
        result.removed++ // already gone is the goal
      } else {
        result.failed.push({
          id,
          title: titleOf.get(id) ?? 'Untitled',
          reason:
            err.status === 403
              ? "HearthShelf's service account isn't allowed to remove books. Turn on Delete for that account on the server."
              : `The server answered ${err.status ?? 'with an error'}.`,
        })
      }
    }
  }
  for (const k of plan.keep) {
    result.kept.push({ id: k.id, title: titleOf.get(k.id) ?? 'Untitled', reason: k.reason })
  }
  appLog.info(
    'duplicates',
    `${actor || 'someone'} cleaned up duplicates: ${result.removed} removed, ${result.kept.length} kept, ${result.failed.length} failed, ${result.movedPlaces} place(s) moved`,
  )
  return result
}
