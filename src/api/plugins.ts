// Admin client for plugins (/hs/plugins): features added to the server with a click.

import { useAuthStore } from '@/store/authStore'

export type PluginId = 'read-along' | 'audio-text'

export interface PluginProgress {
  phase: 'downloading' | 'checking' | 'syncing'
  percent?: number | null
  title?: string
  step?: 'preparing' | 'listening' | 'matching' | 'saving'
  left?: number
}

export interface PluginStatus {
  id: PluginId
  enabled: boolean
  unsupported: 'platform' | 'image_outdated' | null
  downloadBytes: number
  toolVersion: string
  /** Speech models in use. Their licences require the credit to be shown. */
  models: { name: string; by: string; license: string; changed: boolean }[]
  running: boolean
  progress: PluginProgress | null
  error: string | null
  ready: number
  failed: { id: string; title: string; reason: string }[]
}

/** How Audio to text is getting on with one book. */
export interface WrittenBookStatus {
  enabled: boolean
  status: 'asked' | 'working' | 'ready' | 'failed' | null
  reason: string | null
  percent: number | null
}

export const pluginsKey = ['plugins'] as const
export const writtenBookKey = (itemId: string) => ['plugins', 'audio-text', itemId] as const

async function request<T>(path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const token = useAuthStore.getState().token
  const res = await fetch(`/hs/plugins${path}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error ?? String(res.status))
  return body as T
}

export const getPlugins = () => request<{ plugins: PluginStatus[] }>('').then((r) => r.plugins)

export const pluginAction = (id: PluginId, action: 'add' | 'retry' | 'remove') =>
  request<PluginStatus>(`/${id}/${action}`, 'POST')

const bookPath = (itemId: string) => `/audio-text/books/${encodeURIComponent(itemId)}`
export const getWrittenBook = (itemId: string) => request<WrittenBookStatus>(bookPath(itemId))
export const askForWrittenBook = (itemId: string) =>
  request<WrittenBookStatus>(bookPath(itemId), 'POST')
