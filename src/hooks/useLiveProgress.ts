import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { io } from 'socket.io-client'
import { ABS_SOCKET_EVENTS } from '@hearthshelf/core'
import { useAuthStore } from '@/store/authStore'
import { usePlayerStore } from '@/store/playerStore'
import { meKeys } from '@/api/me'

interface ProgressEvent {
  sessionId?: string
  data?: { libraryItemId?: string; episodeId?: string | null; currentTime?: number }
}

// A remote move smaller than this is the same spot (sync rounding, rewind).
const MOVE_MIN_SEC = 5
const REFRESH_DEBOUNCE_MS = 1500

// Live progress from the listener's other devices over ABS's socket (proxied at
// /abs-socket/ by nginx). Refreshes progress-backed queries, and moves a paused
// book here to the spot another device reached (with Undo for a big move).
export function useLiveProgress() {
  const token = useAuthStore((s) => s.token)
  const qc = useQueryClient()

  useEffect(() => {
    if (!token) return
    const socket = io({ path: '/abs-socket/socket.io', transports: ['websocket'] })
    let refreshTimer: number | null = null

    socket.on('connect', () => {
      const current = useAuthStore.getState().token
      if (current) socket.emit(ABS_SOCKET_EVENTS.auth, current)
    })
    socket.on(ABS_SOCKET_EVENTS.userItemProgressUpdated, (ev: ProgressEvent) => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null
        void qc.invalidateQueries({ queryKey: meKeys.me })
        void qc.invalidateQueries({ queryKey: meKeys.itemsInProgress })
        void qc.invalidateQueries({ queryKey: ['personalized'] })
      }, REFRESH_DEBOUNCE_MS)

      const p = usePlayerStore.getState()
      const data = ev.data
      if (!p.libraryItemId || !data || data.libraryItemId !== p.libraryItemId) return
      if ((data.episodeId ?? null) !== p.episodeId) return
      if (ev.sessionId && ev.sessionId === p.sessionId) return
      if (p.isPlaying) return
      const target = data.currentTime
      if (typeof target !== 'number' || !Number.isFinite(target)) return
      if (Math.abs(target - p.currentTime) < MOVE_MIN_SEC) return
      p.seek(target)
    })

    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer)
      socket.removeAllListeners()
      socket.disconnect()
    }
  }, [token, qc])
}
