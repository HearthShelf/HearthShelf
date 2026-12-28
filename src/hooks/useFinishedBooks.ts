import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import type { CompletionsQuery, FinishFixId, HSCompletion } from '@hearthshelf/core'
import { fixCompletion, getCompletions } from '@/api/completions'

/** The finished-books list for one view, year and sort. */
export function useFinishedBooks(query: Omit<CompletionsQuery, 'limit' | 'offset'>) {
  return useInfiniteQuery({
    queryKey: ['completions', 'list', query],
    queryFn: ({ pageParam }) => getCompletions({ ...query, offset: pageParam }),
    initialPageParam: 0,
    // Page by how many rows we already hold, stopping once they account for
    // the server's reported total.
    getNextPageParam: (_last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.rows.length, 0)
      return loaded < (pages[0]?.total ?? 0) ? loaded : undefined
    },
    placeholderData: keepPreviousData,
    staleTime: 60 * 1000,
  })
}

/** Correct one finished book. */
export function useFixFinish() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { row: HSCompletion; fix: FinishFixId; finishedAt?: number }) => {
      return fixCompletion(v.row, v.fix, v.finishedAt)
    },
    // A finish shows up in stats, shelves, progress, profiles and leaderboards,
    // so refresh whatever is on screen and let the rest reload when next opened.
    // Not awaited: the confirmation should not wait for all of it.
    onSuccess: () => {
      void qc.invalidateQueries()
    },
  })
}
