// Admin client for adding Read+Listen to the server (/hs/readalong-setup).

import { useAuthStore } from '@/store/authStore'

export interface ReadAlongProgress {
  phase: 'downloading' | 'checking' | 'syncing'
  percent?: number | null
  title?: string
  step?: 'preparing' | 'listening' | 'matching'
  left?: number
}

export interface ReadAlongSetup {
  enabled: boolean
  installed: boolean
  unsupported: 'platform' | 'image_outdated' | null
  downloadBytes: number
  toolVersion: string
  /** Speech models in use. Their licences require the credit to be shown. */
  models: { name: string; by: string; license: string; changed: boolean }[]
  running: boolean
  progress: ReadAlongProgress | null
  error: string | null
  ready: number
  failed: { id: string; title: string; reason: string }[]
}

export const readAlongSetupKey = ['read-along-setup'] as const

export async function readAlongSetup(action?: 'add' | 'retry' | 'remove'): Promise<ReadAlongSetup> {
  const token = useAuthStore.getState().token
  const res = await fetch(`/hs/readalong-setup${action ? `/${action}` : ''}`, {
    method: action ? 'POST' : 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error ?? String(res.status))
  return body as ReadAlongSetup
}
