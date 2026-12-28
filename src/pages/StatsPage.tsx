import { YearReview } from '@/yearReview/YearReview'
import { useCallback, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { finishedFromProgress, withoutUncounted, type LeaderboardWindow } from '@hearthshelf/core'
import { getCompletions } from '@/api/completions'
import { getListeningStats, getMe, meKeys } from '@/api/me'
import { RecapShareButton } from '@/components/stats/RecapShare'
import { useAuthStore } from '@/store/authStore'
import { getLeaderboard, socialKeys } from '@/api/social'
import { Cover, tintFor } from '@/components/common/Cover'
import { Avatar } from '@/components/common/Avatar'
import { Icon } from '@/components/common/Icon'
import { SectionHead } from '@/components/common/SectionHead'
import { LoadingSpinner } from '@/components/common/LoadingSpinner'
import { ErrorState } from '@/components/common/ErrorState'

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const WINDOW_PILLS: { key: LeaderboardWindow; label: string }[] = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'all', label: 'All time' },
]

// Whole hours, for the compact leaderboard listening column.
function hoursLabel(seconds: number): string {
  return `${Math.floor(seconds / 3600)}h`
}

export function StatsPage() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: meKeys.stats,
    queryFn: getListeningStats,
    staleTime: 60 * 1000,
  })

  // Finish dates for the share card's "books finished" count.
  const { data: me } = useQuery({ queryKey: meKeys.me, queryFn: getMe, staleTime: 60 * 1000 })
  // One small read answers both "how many finished" and which ones to leave out.
  const { data: aside } = useQuery({
    queryKey: ['completions', 'uncounted'],
    queryFn: () => getCompletions({ view: 'uncounted', limit: 100 }),
    staleTime: 60 * 1000,
  })
  const thisYear = new Date().getFullYear()
  const finished = useMemo(
    () =>
      finishedFromProgress(withoutUncounted(me?.mediaProgress, aside?.counts ? aside.rows : [])),
    [me, aside],
  )
  const loadCover = useCallback(async (itemId: string) => {
    const token = useAuthStore.getState().token
    const res = await fetch(`/abs-api/api/items/${itemId}/cover?width=400`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (!res.ok) return null
    return createImageBitmap(await res.blob())
  }, [])

  // Cross-user leaderboard (HearthShelf backend, reads ABS's db). Degrades to an
  // unavailable response when ABS's db isn't mapped, in which case we hide the
  // whole section rather than show an error.
  const [lbWindow, setLbWindow] = useState<LeaderboardWindow>('all')
  const { data: leaderboard } = useQuery({
    queryKey: socialKeys.leaderboard(lbWindow),
    queryFn: () => getLeaderboard(lbWindow),
    staleTime: 5 * 60 * 1000,
  })
  const lbEntries = leaderboard?.available ? leaderboard.entries : []
  // Older servers omit windowsAvailable; treat absent as "no windows" and hide
  // the pills (they still serve all-time).
  const lbWindows = leaderboard?.available && leaderboard.windowsAvailable === true

  // Top items by listening time, resolved with cover + metadata.
  const mostListened = useMemo(() => {
    if (!data) return []
    return Object.values(data.items)
      .map((it) => ({
        id: it.id,
        title: it.mediaMetadata.title ?? 'Untitled',
        author: it.mediaMetadata.authors?.[0]?.name ?? '',
        narrator: it.mediaMetadata.narrators?.[0] ?? '',
        hours: it.timeListening / 3600,
      }))
      .sort((a, b) => b.hours - a.hours)
      .slice(0, 8)
  }, [data])
  const mlMax = mostListened[0]?.hours || 1

  // Last 7 calendar days from the days map (date string -> seconds).
  const week = useMemo(() => {
    if (!data) return []
    const out: { d: string; v: number }[] = []
    const now = new Date()
    for (let i = 6; i >= 0; i--) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
      out.push({
        d: DAY_LABELS[day.getDay()],
        v: Math.round(((data.days[key] ?? 0) / 3600) * 10) / 10,
      })
    }
    return out
  }, [data])
  const weekMax = Math.max(0.1, ...week.map((d) => d.v))
  const hotIdx = week.reduce((m, d, i) => (d.v > week[m].v ? i : m), 0)

  // Last 26 weeks (182 days) of listening, as a heatmap. Each cell's opacity
  // scales with that day's minutes against the busiest day in the window.
  const heat = useMemo(() => {
    if (!data) return { cells: [] as { key: string; ratio: number; mins: number }[] }
    const cells: { key: string; ratio: number; mins: number }[] = []
    const now = new Date()
    let max = 1
    for (let i = 181; i >= 0; i--) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
      const mins = Math.round((data.days[key] ?? 0) / 60)
      max = Math.max(max, mins)
      cells.push({ key, ratio: 0, mins })
    }
    for (const c of cells) c.ratio = c.mins / max
    return { cells }
  }, [data])

  if (isLoading) {
    return (
      <div className="page">
        <LoadingSpinner className="py-12" label="Loading stats..." />
      </div>
    )
  }
  if (isError || !data) {
    return (
      <div className="page">
        <ErrorState message="Could not load your stats." onRetry={refetch} />
      </div>
    )
  }

  const totalH = Math.floor(data.totalTime / 3600)
  const totalM = Math.floor((data.totalTime % 3600) / 60)
  const bookCount = Object.keys(data.items).length
  const todayMin = Math.round(data.today / 60)
  const activeDays = Object.keys(data.days).length

  return (
    <div className="page fade-in">
      <div className="page-head" style={{ display: 'flex', alignItems: 'flex-end', gap: 12 }}>
        <div style={{ marginRight: 'auto' }}>
          <div className="eyebrow">Insights</div>
          <h1 className="title-xl">Your stats</h1>
        </div>
        <RecapShareButton days={data.days} finished={finished} loadCover={loadCover} />
      </div>

      <YearReview />
      <div className="hero-stat">
        <div className="label">Total listening time</div>
        <div className="big-num">
          {totalH}
          <u>h</u>
          {totalM}
          <u>m</u>
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>
          across {bookCount} {bookCount === 1 ? 'book' : 'books'}
        </div>
      </div>

      <div className="stat-tiles">
        <div className="tile">
          <div className="t-ico">
            <Icon name="menu_book" />
          </div>
          <div className="t-num">{bookCount}</div>
          <div className="t-cap">Books listened</div>
        </div>
        {aside?.available && aside.counts && (
          <>
            <Link className="tile tile-link" to="/finished">
              <div className="t-ico">
                <Icon name="check_circle" />
              </div>
              <div className="t-num">{aside.counts.counted}</div>
              <div className="t-cap">
                Books finished <Icon name="chevron_right" />
              </div>
            </Link>
            <Link className="tile tile-link" to={`/finished?year=${thisYear}`}>
              <div className="t-ico">
                <Icon name="event" />
              </div>
              <div className="t-num">
                {aside.years?.find((y) => y.year === thisYear)?.count ?? 0}
              </div>
              <div className="t-cap">
                Finished this year <Icon name="chevron_right" />
              </div>
            </Link>
          </>
        )}
        <div className="tile">
          <div className="t-ico">
            <Icon name="calendar_today" />
          </div>
          <div className="t-num">{activeDays}</div>
          <div className="t-cap">Active days</div>
        </div>
        <div className="tile">
          <div
            className="t-ico"
            style={
              todayMin > 0
                ? {
                    background: 'color-mix(in oklab, var(--accent) 22%, transparent)',
                    color: 'var(--accent)',
                  }
                : {}
            }
          >
            <Icon name="local_fire_department" fill={todayMin > 0} />
          </div>
          <div className="t-num">{todayMin}m</div>
          <div className="t-cap">Today</div>
        </div>
      </div>

      {mostListened.length > 0 && (
        <div className="section">
          <SectionHead icon="trending_up" title="Most listened to" />
          <div className="chart-card" style={{ marginTop: 0 }}>
            <div className="ml-list">
              {mostListened.map((b, i) => (
                <div className="ml-row" key={b.id} data-cv={tintFor(b.title)}>
                  <span className="ml-rank">{i + 1}</span>
                  <Cover itemId={b.id} title={b.title} fs={4} />
                  <div className="ml-meta">
                    <div className="ml-t">{b.title}</div>
                    <div className="ml-s">{[b.author, b.narrator].filter(Boolean).join(' · ')}</div>
                    <div className="ml-bar">
                      <i style={{ width: (b.hours / mlMax) * 100 + '%' }} />
                    </div>
                  </div>
                  <span className="ml-h">
                    {b.hours.toFixed(1)}
                    <small>h</small>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="chart-card">
        <SectionHead icon="bar_chart" title="Last 7 days" />
        <div className="bars">
          {week.map((d, i) => (
            <div className={'bar-col' + (i === hotIdx ? ' hot' : '')} key={i}>
              <span className="v">{d.v}h</span>
              <div className="bar" style={{ height: (d.v / weekMax) * 100 + '%' }} />
              <span className="d">{d.d}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="chart-card" style={{ marginTop: 'var(--s6)' }}>
        <SectionHead icon="calendar_month" title="Last 6 months" />
        <div className="heatmap">
          {heat.cells.map((c) => (
            <i
              key={c.key}
              title={`${c.key}: ${c.mins} min`}
              style={
                c.ratio > 0
                  ? {
                      background: `color-mix(in oklab, var(--accent) ${Math.round(
                        18 + c.ratio * 82,
                      )}%, var(--c-highest))`,
                    }
                  : undefined
              }
            />
          ))}
        </div>
      </div>

      {leaderboard?.available && (lbEntries.length > 0 || lbWindows) && (
        <div className="section">
          <SectionHead icon="groups" title="Leaderboard" />
          {lbWindows && (
            <div className="toolbar2" style={{ marginBottom: 12 }}>
              {WINDOW_PILLS.map((w) => (
                <button
                  key={w.key}
                  className={'pill' + (lbWindow === w.key ? ' on' : '')}
                  onClick={() => setLbWindow(w.key)}
                >
                  {w.label}
                </button>
              ))}
            </div>
          )}
          <div className="chart-card" style={{ marginTop: 0 }}>
            {lbEntries.length === 0 && (
              <div style={{ color: 'var(--text-muted)', fontSize: 14, padding: 'var(--s4) 0' }}>
                No listening recorded in this window yet.
              </div>
            )}
            <div className="ml-list">
              {lbEntries.map((e) => (
                <Link
                  to={`/u/${e.userId}`}
                  className={'ml-row is-link' + (e.isMe ? ' hot' : '')}
                  key={e.userId}
                  data-cv={tintFor(e.username)}
                >
                  <span className="ml-rank">{e.rank}</span>
                  <Avatar userId={e.userId} name={e.username} size={40} />
                  <div className="ml-meta">
                    <div className="ml-t">
                      {e.username}
                      {e.isMe && <small style={{ marginLeft: 6 }}>(you)</small>}
                    </div>
                    <div className="ml-s">{hoursLabel(e.secondsListened)} listened</div>
                  </div>
                  <span className="ml-h">
                    {e.booksFinished}
                    <small>{e.booksFinished === 1 ? 'book' : 'books'}</small>
                  </span>
                  <Icon name="chevron_right" className="ml-go" />
                </Link>
              ))}
            </div>
            <div
              style={{
                marginTop: 'var(--s4)',
                fontSize: 13,
                color: 'var(--text-muted)',
              }}
            >
              <Icon name="visibility_off" />{' '}
              <Link to="/settings">Hide yourself from the leaderboard</Link> under Settings &rsaquo;
              Library.
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
