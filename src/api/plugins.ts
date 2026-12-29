// Admin client for plugins (/hs/plugins): features added to the server with a click.

import type {
  HSAudioTextSettings,
  HSPluginAction,
  HSPluginHistory,
  HSPluginId,
  HSPluginsResponse,
  HSPluginStatus,
  HSReadAlongSettings,
  HSWrittenBookStatus,
} from '@hearthshelf/core'
import { useAuthStore } from '@/store/authStore'

export const pluginsKey = ['plugins'] as const
export const writtenBookKey = (itemId: string) => ['plugins', 'audio-text', itemId] as const

export const pluginHistoryKey = (id: HSPluginId) => ['plugins', id, 'history'] as const

async function request<T>(
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
): Promise<T> {
  const token = useAuthStore.getState().token
  const res = await fetch(`/hs/plugins${path}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const answer = await res.json().catch(() => null)
  if (!res.ok) throw new Error(answer?.error ?? String(res.status))
  return answer as T
}

export const getPlugins = () => request<HSPluginsResponse>('').then((r) => r.plugins)

export const pluginAction = (id: HSPluginId, action: HSPluginAction) =>
  request<HSPluginStatus>(`/${id}/${action}`, 'POST')

export const savePluginSettings = (
  id: HSPluginId,
  patch: Partial<HSAudioTextSettings & HSReadAlongSettings>,
) => request<HSPluginStatus>(`/${id}/settings`, 'POST', patch)

export const convertAllBooks = (action: 'convert-all' | 'stop-all') =>
  request<HSPluginStatus>(`/audio-text/${action}`, 'POST')

export const getPluginHistory = (id: HSPluginId) =>
  request<HSPluginHistory>(`/${id}/history`).then((r) => r.events)

const bookPath = (itemId: string) => `/audio-text/books/${encodeURIComponent(itemId)}`
export const getWrittenBook = (itemId: string) => request<HSWrittenBookStatus>(bookPath(itemId))
export const askForWrittenBook = (itemId: string) =>
  request<HSWrittenBookStatus>(bookPath(itemId), 'POST')
