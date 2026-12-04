/**
 * Series-follow suggestions: series the reader has finished 3+ books of and
 * does not follow. Answered with Follow (a normal series follow) or No thanks
 * (never suggested again). Either answer also clears the tray row, so both the
 * suggestion list and the notifications are refreshed afterwards.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { seriesSuggestionFollow, type HSSeriesSuggestion } from '@hearthshelf/core'
import {
  dismissSeriesSuggestion,
  getSeriesSuggestions,
  seriesSuggestionKeys,
} from '@/api/seriesSuggestions'
import { createSubscription, subscriptionKeys } from '@/api/subscriptions'

export function useSeriesSuggestions() {
  return useQuery<HSSeriesSuggestion[]>({
    queryKey: seriesSuggestionKeys.list,
    queryFn: getSeriesSuggestions,
    staleTime: 5 * 60 * 1000,
  })
}

function useRefresh() {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: seriesSuggestionKeys.list })
    void qc.invalidateQueries({ queryKey: subscriptionKeys.list })
    void qc.invalidateQueries({ queryKey: ['notifications'] })
  }
}

export function useAcceptSeriesSuggestion() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (s: HSSeriesSuggestion) => createSubscription(seriesSuggestionFollow(s)),
    onSuccess: refresh,
  })
}

export function useDismissSeriesSuggestion() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (absSeriesId: string) => dismissSeriesSuggestion(absSeriesId),
    onSuccess: refresh,
  })
}
