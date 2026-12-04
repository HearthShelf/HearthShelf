import { useNavigate } from 'react-router-dom'
import { seriesSuggestReason } from '@hearthshelf/core'
import { Icon } from '@/components/common/Icon'
import {
  useAcceptSeriesSuggestion,
  useDismissSeriesSuggestion,
  useSeriesSuggestions,
} from '@/hooks/useSeriesSuggestions'

// Series the reader keeps finishing but does not follow. Follow adds the series
// to what they follow; the X says no, and that series is not suggested again -
// here or in the notification tray. Renders nothing when there is nothing to
// suggest.
export function SeriesRecommendations() {
  const navigate = useNavigate()
  const { data } = useSeriesSuggestions()
  const accept = useAcceptSeriesSuggestion()
  const decline = useDismissSeriesSuggestion()
  const suggestions = data ?? []
  if (!suggestions.length) return null
  const busy = accept.isPending || decline.isPending

  return (
    <>
      <div className="up-section-row">
        <h3>Recommendations</h3>
        <span>Series you keep reading but don't follow yet</span>
      </div>
      <div className="up-series-list">
        {suggestions.map((s) => (
          <div
            key={s.absSeriesId}
            className="up-series-row up-rec-row"
            onClick={() => navigate(`/series/${encodeURIComponent(s.absSeriesId)}`)}
          >
            {s.coverArtUrl ? (
              <img className="up-series-cover" src={s.coverArtUrl} alt="" />
            ) : (
              <div className="up-series-cover up-cover-ph" />
            )}
            <div className="up-series-meta">
              <div className="up-series-label">{seriesSuggestReason(s)}</div>
              <div className="up-series-next">{s.seriesTitle}</div>
            </div>
            <button
              className="pill on"
              disabled={busy}
              title="Get notified when a new book in this series is released"
              onClick={(e) => {
                e.stopPropagation()
                accept.mutate(s)
              }}
            >
              <Icon name="notifications" /> Follow
            </button>
            <button
              className="up-row-btn"
              title="Don't suggest this series again"
              aria-label={`Don't suggest ${s.seriesTitle} again`}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation()
                decline.mutate(s.absSeriesId)
              }}
            >
              <Icon name="close" />
            </button>
            <Icon name="chevron_right" />
          </div>
        ))}
      </div>
    </>
  )
}
