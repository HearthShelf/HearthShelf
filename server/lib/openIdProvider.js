// Does this server's own OpenID sign-in lead to HearthShelf accounts? A paired
// box already offers those, so the sign-in page would show the same choice twice.
// Decided by the provider ABS is set to use, never by the button's label, which
// an admin can word however they like.

import { getHostedConfig } from './hosted.js'

const ABS_URL = (process.env.ABS_SERVER_URL || 'http://127.0.0.1:13378').replace(/\/$/, '')

// Exact host only: d.hearthshelf.com names belong to people's own servers, which
// can run a provider of their own.
const HEARTHSHELF_ISSUER_HOST = 'clerk.hearthshelf.com'

// GET /hs/runtime is public and hit on every page load, so don't ask ABS each time.
const TTL_MS = 60 * 1000
let cached = null // { at, value }

export function isHearthShelfIssuer(issuer) {
  try {
    return new URL(String(issuer)).hostname === HEARTHSHELF_ISSUER_HOST
  } catch {
    return false
  }
}

// False whenever it can't be told, so a real provider's button is never hidden.
export async function openIdIsHearthShelf() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value
  try {
    const token = (await getHostedConfig())?.absAdminToken
    if (!token) return false
    const res = await fetch(`${ABS_URL}/api/auth-settings`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    })
    if (!res.ok) return false
    const value = isHearthShelfIssuer((await res.json())?.authOpenIDIssuerURL)
    cached = { at: Date.now(), value }
    return value
  } catch {
    return false
  }
}
