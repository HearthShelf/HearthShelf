// Early versions of pairing (June 2026) wrote HearthShelf's sign-in service into
// ABS as its OpenID provider. Pairing no longer works that way, but the settings
// stayed behind and put a second "Sign in with HearthShelf" on the sign-in page.
// Clear them once at startup. Any other provider is the admin's own: leave it.

import { getServiceToken } from './serviceCredential.js'
import { getHostedConfig } from './hosted.js'
import { appLog } from './appLog.js'

const ABS_URL = (process.env.ABS_SERVER_URL || 'http://127.0.0.1:13378').replace(/\/$/, '')

// Exact host only: d.hearthshelf.com names belong to people's own servers, which
// can run a provider of their own.
const LEGACY_ISSUER_HOST = 'clerk.hearthshelf.com'

function isLegacyIssuer(issuer) {
  try {
    return new URL(String(issuer)).hostname === LEGACY_ISSUER_HOST
  } catch {
    return false
  }
}

// On AIO this process and ABS start together, and ABS takes longer.
export async function waitForAbs({ tries = 24, delayMs = 2500 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`${ABS_URL}/status`, { signal: AbortSignal.timeout(3000) })
      if (res.ok) return true
    } catch {
      // not up yet
    }
    if (i < tries - 1) await new Promise((r) => setTimeout(r, delayMs))
  }
  return false
}

// Returns true when it removed something. Never throws: startup must go on.
export async function removeLegacyOpenId() {
  try {
    // Without pairing there is no HearthShelf button to take this one's place.
    const cfg = await getHostedConfig()
    if (!cfg?.issuer || !cfg?.jwksUrl) return false
    const token = await getServiceToken()
    if (!token) return false
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

    const current = await fetch(`${ABS_URL}/api/auth-settings`, { headers })
    if (!current.ok) return false
    const settings = await current.json()
    if (!isLegacyIssuer(settings?.authOpenIDIssuerURL)) return false

    // ABS ignores an empty list, so fall back to passwords rather than leave
    // OpenID on.
    const methods = (settings.authActiveAuthMethods ?? []).filter((m) => m !== 'openid')
    const res = await fetch(`${ABS_URL}/api/auth-settings`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        authActiveAuthMethods: methods.length ? methods : ['local'],
        authOpenIDIssuerURL: null,
        authOpenIDAuthorizationURL: null,
        authOpenIDTokenURL: null,
        authOpenIDUserInfoURL: null,
        authOpenIDJwksURL: null,
        authOpenIDClientID: null,
        authOpenIDClientSecret: null,
        authOpenIDButtonText: 'Login with OpenId',
        authOpenIDAutoLaunch: false,
        authOpenIDAutoRegister: false,
        authOpenIDMatchExistingBy: null,
      }),
    })
    if (!res.ok) {
      appLog.warn('hosted', `could not remove the old HearthShelf OpenID settings (${res.status})`)
      return false
    }
    appLog.info('hosted', 'removed the old HearthShelf OpenID settings; use the HearthShelf button')
    return true
  } catch {
    return false
  }
}
