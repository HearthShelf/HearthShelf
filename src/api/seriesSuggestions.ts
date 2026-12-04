// Series-follow suggestions client (/hs/series-suggestions on the HearthShelf
// backend, ABS-bearer). Reads degrade to an empty list so an older server, or
// one without the ABS database mounted, simply shows no Recommendations.
// Following a suggestion is a normal follow (api/subscriptions.ts).

import { useAuthStore } from '@/store/authStore'
import type { HSSeriesSuggestion, HSSeriesSuggestionsResponse } from '@hearthshelf/core'

export const seriesSuggestionKeys = {
  list: ['series-suggestions'] as const,
}

function headers(json = false): Record<string, string> {
  const token = useAuthStore.getState().token
  return {
    Accept: 'application/json',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

export async function getSeriesSuggestions(): Promise<HSSeriesSuggestion[]> {
  try {
    const res = await fetch('/hs/series-suggestions', { headers: headers() })
    if (!res.ok) return []
    const data = (await res.json()) as HSSeriesSuggestionsResponse
    return data.suggestions ?? []
  } catch {
    return []
  }
}

/** "No thanks": never suggest this series again, here or in the tray. */
export async function dismissSeriesSuggestion(absSeriesId: string): Promise<void> {
  const res = await fetch('/hs/series-suggestions/dismiss', {
    method: 'POST',
    headers: headers(true),
    body: JSON.stringify({ absSeriesId }),
  })
  if (!res.ok) throw new Error(`Could not dismiss (${res.status})`)
}
