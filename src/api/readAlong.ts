// Read with audio sentence timings (GET /hs/readalong/:itemId). Null when the book
// has none, so the reader simply behaves as a plain reader.

import { useAuthStore } from '@/store/authStore'
import { parseReadAlongTimings } from '@hearthshelf/core'
import type { HSReadAlongResponse, ReadAlongTimings } from '@hearthshelf/core'

export const readAlongKey = (itemId: string) => ['read-along', itemId] as const

export async function getReadAlong(itemId: string): Promise<ReadAlongTimings | null> {
  const token = useAuthStore.getState().token
  const res = await fetch(`/hs/readalong/${encodeURIComponent(itemId)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`read-along ${res.status}`)
  const body = (await res.json().catch(() => null)) as HSReadAlongResponse | null
  return body?.available ? parseReadAlongTimings(body.timings) : null
}
