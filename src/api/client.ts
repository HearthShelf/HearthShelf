import { useAuthStore } from '@/store/authStore'

// All requests go through /abs-api/* which the dev proxy (and nginx in prod)
// forwards to the ABS origin root. Pass the real ABS path - including the
// leading /api for REST routes, or /login, /api/authorize for auth - and this
// prefixes /abs-api so CORS never enters the picture.
const BASE = '/abs-api'

// Thrown on a non-2xx ABS response. `status` is the HTTP code; `body` is the raw
// response text (ABS often returns a plain-language reason like "Username already
// taken"), so callers can surface a helpful message instead of a bare status.
export class ABSRequestError extends Error {
  status: number
  body: string
  constructor(status: number, body: string) {
    super(body || `ABS API error: ${status}`)
    this.name = 'ABSRequestError'
    this.status = status
    this.body = body
  }
}

// The token to keep for a signed-in user. ABS 2.x hands back a long-lived
// `token`; the next major version drops it and only returns a short-lived
// `accessToken` that is renewed through the refresh cookie ABS sets on /login.
export function sessionTokenOf(user: unknown): string | null {
  const u = user as { token?: unknown; accessToken?: unknown } | null | undefined
  if (typeof u?.token === 'string' && u.token) return u.token
  if (typeof u?.accessToken === 'string' && u.accessToken) return u.accessToken
  return null
}

// Milliseconds until a JWT should be renewed (5 minutes before it expires), or
// null for tokens that never expire (ABS 2.x legacy tokens have no exp).
export function msUntilRefresh(token: string | null): number | null {
  if (!token) return null
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown }
    if (typeof json.exp !== 'number') return null
    return Math.max(0, json.exp * 1000 - Date.now() - 5 * 60_000)
  } catch {
    return null
  }
}

let refreshInFlight: Promise<string | null> | null = null

// Ask ABS for a new access token using its httpOnly refresh cookie. Resolves to
// null when there is no cookie or it has expired (the caller then signs out as
// before). Concurrent callers share one request.
export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight
  refreshInFlight = (async () => {
    try {
      const res = await fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' })
      if (!res.ok) return null
      const data = (await res.json().catch(() => null)) as { user?: unknown } | null
      const next = sessionTokenOf(data?.user)
      if (next) useAuthStore.getState().setToken(next)
      return next
    } catch {
      return null
    } finally {
      setTimeout(() => {
        refreshInFlight = null
      }, 0)
    }
  })()
  return refreshInFlight
}

function send(path: string, options: RequestInit, token: string | null) {
  return fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  })
}

const NO_REFRESH = /^\/(login|logout|auth\/)/

export async function absRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = useAuthStore.getState().token
  let res = await send(path, options, token)
  // An expired access token: renew it once from the refresh cookie and retry.
  if (res.status === 401 && token && !NO_REFRESH.test(path)) {
    const next = await refreshAccessToken()
    if (next && next !== token) res = await send(path, options, next)
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new ABSRequestError(res.status, body)
  }
  // Some mutating routes (PATCH progress, DELETE bookmark) return an empty body
  // or a plain "OK" string rather than JSON. Parse JSON only when present.
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    return undefined as T
  }
}
