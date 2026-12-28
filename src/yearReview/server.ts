import { getMe, getListeningStats } from '@/api/me'
import { getProfile } from '@/api/social'
import { getRatings } from '@/api/ratings'
import { useAuthStore } from '@/store/authStore'
import { withoutUncounted, type HSStatsHistory } from '@hearthshelf/core'
import { getUncounted } from '@/api/completions'
import { buildYears } from './model'

export function useReviewTarget() {
  return useAuthStore((s) => s.token)
}
function read(token: string, path: string) {
  return fetch(path, { headers: { Authorization: 'Bearer ' + token } })
}
export async function loadYears(token: string) {
  const [me, stats, history, ratings, uncounted] = await Promise.all([
    getMe(),
    getListeningStats(),
    read(token, '/hs/stats/history?range=all')
      .then(async (r) => (r.ok ? ((await r.json()) as HSStatsHistory).days : []))
      .catch(() => []),
    getRatings().catch(() => ({})),
    getUncounted(),
  ])
  const profile = await getProfile(me.id)
  const days = {
    ...Object.fromEntries((history ?? []).map((d) => [d.date, d.secondsListened])),
    ...stats.days,
  }
  return buildYears(
    { ...stats, days },
    withoutUncounted(me.mediaProgress, uncounted),
    ratings,
    profile.status === 'ok' ? profile.profile : undefined,
  )
}
export function cover(token: string, id: string) {
  return read(token, '/abs-api/api/items/' + encodeURIComponent(id) + '/cover?width=400')
}
