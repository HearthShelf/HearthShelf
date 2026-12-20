// Contact links ("find me elsewhere") for member profiles.
//
// The handles live on the member's HearthShelf account, not on this box, and the
// member chooses per server whether to show them (off until they turn it on).
// When a profile is built we ask the control plane for that member's links with
// our server secret; it answers only for members who switched this server on.
// Members who never signed in through their HearthShelf account have no account
// id here, so they simply have no links.
//
// Failure is always "no links": a profile must never wait on, or break because
// of, the control plane. Answers are cached briefly so a profile that refreshes
// every minute doesn't call out every minute.

import { normalizeContactLinks } from '@hearthshelf/core'
import { getServerId } from '../db.js'
import { getHostedConfig, getCpSubjectsForAbsUsers } from './hosted.js'

const CACHE_MS = 5 * 60 * 1000
const TIMEOUT_MS = 3000
const cache = new Map() // absUserId -> { at, links }

/** Drop cached answers (tests, or after pairing changes). */
export function clearContactLinksCache() {
  cache.clear()
}

/** The contact links one member shows on this server, or [] (never throws). */
export async function getContactLinksFor(absUserId, { fetchImpl = fetch } = {}) {
  if (!absUserId) return []
  const hit = cache.get(absUserId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.links
  let links = []
  try {
    links = await fetchLinks(absUserId, fetchImpl)
  } catch {
    links = []
  }
  cache.set(absUserId, { at: Date.now(), links })
  return links
}

async function fetchLinks(absUserId, fetchImpl) {
  const cfg = await getHostedConfig().catch(() => null)
  if (!cfg?.serverSecret || !cfg?.issuer) return []
  const serverId = await getServerId()
  const subjects = await getCpSubjectsForAbsUsers(serverId, [absUserId])
  const subject = subjects.get(String(absUserId))
  if (!subject) return []
  const res = await fetchImpl(`${cfg.issuer.replace(/\/$/, '')}/servers/contacts-for-server`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      server_id: serverId,
      server_secret: cfg.serverSecret,
      user_ids: [subject],
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) return []
  const data = await res.json().catch(() => null)
  return normalizeContactLinks(data?.contacts?.[subject])
}
