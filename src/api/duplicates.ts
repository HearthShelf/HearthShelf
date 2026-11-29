// Client for HearthShelf's own duplicate-book cleanup and its own user
// permissions (server/routes/duplicates.js). The cleanup runs on the backend
// with HearthShelf's service account, so the person pressing "Clean up" needs
// HearthShelf's 'cleanDuplicates' permission, not the book server's "delete".

import { useAuthStore } from '@/store/authStore'

export const hsDuplicateKeys = {
  list: ['hs', 'duplicates'] as const,
  permissions: ['hs', 'permissions'] as const,
}

export interface HsDuplicateGroup {
  libraryId: string
  keeper: { id: string; title: string }
  duplicates: { id: string; isMissing: boolean }[]
}

export interface HsDuplicatesResponse {
  /** false: no service account on this box (slim image), so the server can't clean up. */
  available: boolean
  /** The caller may run cleanup (admin/root, or granted 'cleanDuplicates'). */
  canCleanUp: boolean
  groups: HsDuplicateGroup[]
}

export interface HsCleanupEntry {
  id: string
  title: string
  reason: string
}

export interface HsCleanupResult {
  removed: number
  kept: HsCleanupEntry[]
  failed: HsCleanupEntry[]
  movedPlaces: number
  movedBookmarks: number
}

export interface HsPermissionInfo {
  label: string
  description: string
}

export interface HsPermissionsResponse {
  catalog: Record<string, HsPermissionInfo>
  mine: string[]
  /** Admins only: { [userId]: permission[] } for every plain user with a grant. */
  grants?: Record<string, string[]>
}

/** A /hs request that failed; `code` is the backend's `error` field when it sent one. */
export class HsRequestError extends Error {
  status: number
  code: string | null
  constructor(status: number, code: string | null) {
    super(code ? `${code} (${status})` : `HearthShelf server ${status}`)
    this.status = status
    this.code = code
  }
}

async function hsFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = useAuthStore.getState().token
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  })
  if (!res.ok) {
    let code: string | null = null
    try {
      const body = (await res.json()) as { error?: unknown }
      if (typeof body?.error === 'string') code = body.error
    } catch {
      // not JSON - keep the status only
    }
    throw new HsRequestError(res.status, code)
  }
  return res.json() as Promise<T>
}

export function getHsDuplicates(fresh = false): Promise<HsDuplicatesResponse> {
  return hsFetch<HsDuplicatesResponse>(`/hs/duplicates${fresh ? '?fresh=1' : ''}`)
}

/** Move every listener's place to the copy that stays, then remove the extra entries. */
export function runHsDuplicateCleanup(): Promise<HsCleanupResult> {
  return hsFetch<HsCleanupResult>('/hs/duplicates/cleanup', { method: 'POST' })
}

export function getHsPermissions(): Promise<HsPermissionsResponse> {
  return hsFetch<HsPermissionsResponse>('/hs/permissions')
}

export function setHsPermission(
  userId: string,
  permission: string,
  granted: boolean,
): Promise<{ userId: string; permissions: string[] }> {
  return hsFetch(`/hs/permissions/${encodeURIComponent(userId)}`, {
    method: 'PUT',
    body: JSON.stringify({ permission, granted }),
  })
}
