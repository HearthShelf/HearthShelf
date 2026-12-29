// Admin client for plugins (/hs/plugins): features added to the server with a click.

import type {
  HSPluginAction,
  HSPluginId,
  HSPluginsResponse,
  HSPluginStatus,
  HSWrittenBookStatus,
} from '@hearthshelf/core'
import { useAuthStore } from '@/store/authStore'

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

export const getPlugins = () => request<HSPluginsResponse>('').then((r) => r.plugins)

export const pluginAction = (id: HSPluginId, action: HSPluginAction) =>
  request<HSPluginStatus>(`/${id}/${action}`, 'POST')

const bookPath = (itemId: string) => `/audio-text/books/${encodeURIComponent(itemId)}`
export const getWrittenBook = (itemId: string) => request<HSWrittenBookStatus>(bookPath(itemId))
export const askForWrittenBook = (itemId: string) =>
  request<HSWrittenBookStatus>(bookPath(itemId), 'POST')
