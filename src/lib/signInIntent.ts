/**
 * Browser-bound record that THIS tab started a sign-in.
 *
 * The sign-in landing pages (ABS OpenID and "Sign in with HearthShelf") accept
 * a token or grant from the URL. Without a check, anyone could send a link
 * carrying THEIR credential and quietly sign the reader into the sender's
 * account (login CSRF). The login page marks the tab before it navigates away;
 * a landing that finds no fresh mark asks the person to confirm the account
 * before anything is installed.
 */
const PREFIX = 'hs.signin-started.'
const MAX_AGE_MS = 15 * 60 * 1000

export type SignInKind = 'oidc' | 'hosted'

export function markSignInStarted(kind: SignInKind): void {
  try {
    sessionStorage.setItem(PREFIX + kind, String(Date.now()))
  } catch {
    // Storage blocked: the landing page falls back to asking for confirmation.
  }
}

/** True when this tab started a `kind` sign-in recently. Consumes the mark. */
export function consumeSignInStarted(kind: SignInKind): boolean {
  try {
    const raw = sessionStorage.getItem(PREFIX + kind)
    sessionStorage.removeItem(PREFIX + kind)
    const at = Number(raw)
    return Number.isFinite(at) && at > 0 && Date.now() - at < MAX_AGE_MS
  } catch {
    return false
  }
}
