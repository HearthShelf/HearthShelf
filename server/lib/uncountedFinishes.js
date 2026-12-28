// Finishes a listener asked us not to count: a second copy of a book they
// already counted, or a stray finish they want to keep marked in ABS. The book
// stays finished in AudiobookShelf (so it is not suggested as the next listen);
// it only drops out of the numbers.
//
// Every finished-book count in lib/absdb.js reads ABS's database, which cannot
// be joined to ours, so the exclusions travel as a literal list in the SQL.
// There are only ever a handful per person.

import { db, getServerId } from '../db.js'

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

let pairs = null // Set of 'userId|mediaItemId', loaded on first use

async function load() {
  if (pairs) return pairs
  const serverId = await getServerId()
  const res = await db.execute({
    sql: `SELECT user_id, media_item_id FROM uncounted_finishes WHERE server_id = ?`,
    args: [serverId],
  })
  pairs = new Set(res.rows.map((r) => `${r.user_id}|${r.media_item_id}`))
  return pairs
}

/** media ids this user does not want counted. */
export async function getUncountedForUser(userId) {
  const prefix = `${userId}|`
  const out = new Set()
  for (const key of await load()) if (key.startsWith(prefix)) out.add(key.slice(prefix.length))
  return out
}

/** SQL to AND onto a query over mediaProgresses, or '' when nothing is excluded.
 *  `alias` is the table's alias in that query ('' for none). */
export async function countedOnlySql(alias = 'mp') {
  let keys
  try {
    keys = [...(await load())]
  } catch {
    return ''
  }
  const safe = keys.filter((k) => k.split('|').every((id) => SAFE_ID.test(id)))
  if (!safe.length) return ''
  const col = alias ? `${alias}.` : ''
  return ` AND (${col}userId || '|' || ${col}mediaItemId) NOT IN (${safe.map((k) => `'${k}'`).join(', ')})`
}

export async function setCounted(userId, mediaItemId, counted) {
  if (![userId, mediaItemId].every((id) => SAFE_ID.test(String(id)))) return false
  const serverId = await getServerId()
  await db.execute(
    counted
      ? {
          sql: `DELETE FROM uncounted_finishes
                 WHERE server_id = ? AND user_id = ? AND media_item_id = ?`,
          args: [serverId, String(userId), String(mediaItemId)],
        }
      : {
          sql: `INSERT OR IGNORE INTO uncounted_finishes
                  (server_id, user_id, media_item_id, created_at)
                VALUES (?, ?, ?, ?)`,
          args: [serverId, String(userId), String(mediaItemId), Date.now()],
        },
  )
  pairs = null
  return true
}
