/**
 * The caller's finished books, from the HearthShelf backend
 * (/hs/completions).
 *
 * The same books the Stats numbers count, plus HearthShelf's own re-read
 * counter. ABS keeps a single finishedAt per (user, book) that a re-finish
 * overwrites, so it cannot say how many times.
 */
import { useAuthStore } from '@/store/authStore'
import {
  completionsQuery,
  finishFixBody,
  type CompletionsQuery,
  type FinishFixId,
  type HSCompletion,
  type HSCompletionsResponse,
} from '@hearthshelf/core'

const PAGE_SIZE = 50

async function request(query: string, init?: RequestInit): Promise<Response> {
  const token = useAuthStore.getState().token
  const res = await fetch(`/hs/completions${query}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!res.ok) throw new Error(`Completions ${res.status}`)
  return res
}

export async function getCompletions(query: CompletionsQuery = {}): Promise<HSCompletionsResponse> {
  const res = await request(completionsQuery({ limit: PAGE_SIZE, ...query }))
  return res.json() as Promise<HSCompletionsResponse>
}

/** Finishes left out of the numbers, for totals worked out in the browser.
 *  Empty when the server cannot say. */
export async function getUncounted(): Promise<HSCompletion[]> {
  try {
    const res = await getCompletions({ view: 'uncounted', limit: 100 })
    return res.counts ? res.rows : []
  } catch {
    return []
  }
}

export async function fixCompletion(
  row: HSCompletion,
  fix: FinishFixId,
  finishedAt?: number,
): Promise<void> {
  await request('', {
    method: 'PATCH',
    body: JSON.stringify(finishFixBody(row, fix, finishedAt)),
  })
}
