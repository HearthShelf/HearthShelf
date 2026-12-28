import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  defaultFinishedDir,
  FINISHED_SORTS,
  finishFixes,
  type FinishFix,
  type HSCompletion,
  type HSCompletionSort,
  type HSCompletionView,
} from '@hearthshelf/core'
import { useFinishedBooks, useFixFinish } from '@/hooks/useFinishedBooks'
import { useRatings, useSetRating } from '@/hooks/useRatings'
import { useToast } from '@/hooks/useToast'
import { Cover, tintFor } from '@/components/common/Cover'
import { Icon } from '@/components/common/Icon'
import { Modal } from '@/components/common/Modal'
import { StarRating } from '@/components/common/StarRating'
import { LoadingSpinner } from '@/components/common/LoadingSpinner'
import { ErrorState } from '@/components/common/ErrorState'
import { formatDuration } from '@/lib/format'

const FIX_ICON: Record<FinishFix['id'], string> = {
  setDate: 'event',
  fewer: 'replay',
  uncount: 'block',
  count: 'undo',
  refinish: 'check_circle',
  unfinish: 'remove_done',
}

function finishedOn(row: HSCompletion): string {
  if (!row.lastFinishedAt) return 'Date unknown'
  return new Date(row.lastFinishedAt).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

const VIEW_NOTE: Record<HSCompletionView, string> = {
  counted: '',
  duplicates:
    "These look like the same book counted more than once. If one is a copy, choose Don't count this copy. It stays finished, so it won't come up as your next book.",
  uncounted:
    'These are left out of your numbers: books you chose not to count, and finished books that lost their mark because they were opened again.',
}

/** Every book the listener has finished: the list behind the Stats numbers, with
 *  the tools to correct it. The address holds the view, year and sort, so Stats
 *  can link straight to one year. */
export function FinishedBooksPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { data: ratings } = useRatings()
  const setRating = useSetRating()
  const { toast, show } = useToast()
  const fix = useFixFinish()
  const [asking, setAsking] = useState<{ row: HSCompletion; fix: FinishFix } | null>(null)

  const view = (params.get('view') ?? 'counted') as HSCompletionView
  const sort = (params.get('sort') ?? 'finished') as HSCompletionSort
  const dir = params.get('dir')
  const direction = dir === 'asc' || dir === 'desc' ? dir : defaultFinishedDir(sort)
  const year = Number(params.get('year')) || null
  const set = (changes: Record<string, string | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const [k, v] of Object.entries(changes)) {
          if (v) next.set(k, v)
          else next.delete(k)
        }
        return next
      },
      { replace: true },
    )

  const {
    data,
    isLoading,
    isError,
    isPlaceholderData,
    refetch,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useFinishedBooks({ view, sort, dir: direction, year: view === 'counted' ? year : null })

  // Fixing the last duplicate empties that view; go back to the list.
  const first = data?.pages[0]
  const emptied = !isPlaceholderData && view !== 'counted' && !!first?.counts && first.total === 0
  useEffect(() => {
    if (emptied) set({ view: null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emptied])

  if (isLoading) return <LoadingSpinner />
  if (isError || !data || !first) {
    return (
      <div className="page">
        <ErrorState message="Could not load your finished books." onRetry={refetch} />
      </div>
    )
  }

  const rows = data.pages.flatMap((p) => p.rows)
  // Servers from before sorting and fixing send neither of these.
  const { counts, years = [] } = first
  const apply = (row: HSCompletion, f: FinishFix, finishedAt?: number) => {
    setAsking(null)
    fix.mutate(
      { row, fix: f.id, finishedAt },
      {
        onSuccess: () => show(f.done),
        onError: () => show("That didn't save. Try again."),
      },
    )
  }
  const choose = (row: HSCompletion, f: FinishFix) =>
    f.id === 'setDate' || f.confirm ? setAsking({ row, fix: f }) : apply(row, f)

  const books = (n: number) => `${n} book${n === 1 ? '' : 's'}`

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div className="eyebrow">Insights</div>
        <h1 className="title-xl">Finished</h1>
        <p className="page-sub">
          {!first.available || (counts ? counts.counted : first.total) === 0
            ? 'Every book you have finished, and when.'
            : year && view === 'counted'
              ? `${books(first.total)} finished in ${year}.`
              : `${books(counts ? counts.counted : first.total)} finished.`}
        </p>
      </div>

      {/* An unavailable log is not an empty one: on a slim install the backend
          has no AudiobookShelf database to read, so say that rather than
          implying the listener has finished nothing. */}
      {!first.available ? (
        <div className="empty-state">
          <Icon name="database_off" />
          <h3>This server can't provide it</h3>
          <p>
            Your finished-books history needs read access to the AudiobookShelf database. Ask your
            admin to map it, and this page will fill in.
          </p>
        </div>
      ) : (
        <>
          {counts && (counts.duplicates > 0 || counts.uncounted > 0) && (
            <div className="toolbar2 fin-bar">
              <div className="seg">
                {(
                  [
                    ['counted', 'Finished', counts.counted],
                    ['duplicates', 'Counted twice?', counts.duplicates],
                    ['uncounted', 'Not counted', counts.uncounted],
                  ] as const
                )
                  .filter(([id, , n]) => id === 'counted' || n > 0)
                  .map(([id, label, n]) => (
                    <button
                      key={id}
                      className={view === id ? 'on' : ''}
                      onClick={() => set({ view: id === 'counted' ? null : id })}
                    >
                      {label} {n}
                    </button>
                  ))}
              </div>
            </div>
          )}

          {counts && view === 'counted' && years.length > 1 && (
            <div className="toolbar2 fin-bar">
              <button className={'pill' + (year ? '' : ' on')} onClick={() => set({ year: null })}>
                All years
              </button>
              {years.map((y) => (
                <button
                  key={y.year}
                  className={'pill' + (year === y.year ? ' on' : '')}
                  onClick={() => set({ year: year === y.year ? null : String(y.year) })}
                >
                  {y.year} · {y.count}
                </button>
              ))}
            </div>
          )}

          {counts && view !== 'duplicates' && rows.length > 1 && (
            <div className="toolbar2 fin-bar">
              <span className="fin-sort-label">Sort by</span>
              {FINISHED_SORTS.map((s) => (
                <button
                  key={s.id}
                  className={'pill' + (sort === s.id ? ' on' : '')}
                  title={sort === s.id ? 'Reverse the order' : undefined}
                  onClick={() =>
                    sort === s.id
                      ? set({ dir: direction === 'asc' ? 'desc' : 'asc' })
                      : set({ sort: s.id === 'finished' ? null : s.id, dir: null })
                  }
                >
                  {s.label}
                  {sort === s.id && (
                    <Icon name={direction === 'asc' ? 'arrow_upward' : 'arrow_downward'} />
                  )}
                </button>
              ))}
            </div>
          )}

          {VIEW_NOTE[view] && <p className="fin-note">{VIEW_NOTE[view]}</p>}

          {rows.length === 0 ? (
            <div className="empty-state">
              <Icon name="check_circle" />
              <h3>{year ? `Nothing finished in ${year}` : 'Nothing finished yet'}</h3>
              <p>Books show up here once you finish them.</p>
            </div>
          ) : (
            <div className="series-list">
              {rows.map((r) => (
                <FinishedRow
                  key={r.mediaItemId}
                  row={r}
                  fixable={!!counts}
                  rating={ratings?.[r.libraryItemId] ?? null}
                  onRate={(n) => setRating.mutate({ itemKey: r.libraryItemId, rating: n })}
                  onOpen={() => r.libraryItemId && navigate(`/book/${r.libraryItemId}`)}
                  onFix={(f) => choose(r, f)}
                />
              ))}
            </div>
          )}
          {hasNextPage && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 16 }}>
              <button
                className="pill"
                disabled={isFetchingNextPage}
                onClick={() => fetchNextPage()}
              >
                {isFetchingNextPage
                  ? 'Loading...'
                  : `Show more (${first.total - rows.length} left)`}
              </button>
            </div>
          )}
        </>
      )}

      {asking?.fix.id === 'setDate' && (
        <FinishDateModal
          row={asking.row}
          onClose={() => setAsking(null)}
          onSave={(ms) => apply(asking.row, asking.fix, ms)}
        />
      )}
      {asking?.fix.confirm && (
        <Modal
          title={asking.fix.label}
          onClose={() => setAsking(null)}
          foot={
            <>
              <button className="btn" onClick={() => setAsking(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" onClick={() => apply(asking.row, asking.fix)}>
                Take it off
              </button>
            </>
          }
        >
          <p>{asking.fix.confirm}</p>
        </Modal>
      )}
      {toast && (
        <div className="p-toast">
          <Icon name="check_circle" fill /> {toast}
        </div>
      )}
    </div>
  )
}

function FinishedRow({
  row,
  fixable,
  rating,
  onRate,
  onOpen,
  onFix,
}: {
  row: HSCompletion
  fixable: boolean
  rating: number | null
  onRate: (n: number | null) => void
  onOpen: () => void
  onFix: (f: FinishFix) => void
}) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [open])

  return (
    <div
      className="sl-row"
      data-cv={tintFor(row.title)}
      style={row.libraryItemId ? undefined : { cursor: 'default' }}
      onClick={onOpen}
    >
      <div className="sl-num">
        <Icon name={row.stillFinished === false ? 'replay' : 'check_circle'} fill />
      </div>
      <Cover itemId={row.libraryItemId} title={row.title} fs={6} className="sl-cover" />
      <div className="sl-meta">
        <div className="sl-title">
          {row.title}
          {row.completions > 1 && (
            <span className="badges">
              <span className="badge-pill">Read {row.completions}x</span>
            </span>
          )}
        </div>
        <div className="sl-sub">
          {[row.author, finishedOn(row), formatDuration(row.durationSec)]
            .filter(Boolean)
            .join(' · ')}
          {row.stillFinished === false && ' · Not marked finished now'}
        </div>
      </div>
      <div className="sl-rating">
        {row.libraryItemId && <StarRating value={rating} onChange={onRate} size={15} />}
      </div>
      {fixable ? (
        <div className="menu-wrap fin-menu" onClick={(e) => e.stopPropagation()}>
          <button
            className="icon-btn"
            aria-label={`Fix ${row.title}`}
            title="Fix this entry"
            onClick={() => setOpen((o) => !o)}
          >
            <Icon name="more_horiz" />
          </button>
          {open && (
            <div className="menu-pop">
              {finishFixes(row).map((f) => (
                <button
                  key={f.id}
                  className={'mp-item' + (f.confirm ? ' danger' : '')}
                  onClick={() => {
                    setOpen(false)
                    onFix(f)
                  }}
                >
                  <Icon name={FIX_ICON[f.id]} /> {f.label}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <button className="icon-btn sl-play" onClick={onOpen} aria-label="Open">
          <Icon name="chevron_right" />
        </button>
      )}
    </div>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')
const dateValue = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function FinishDateModal({
  row,
  onClose,
  onSave,
}: {
  row: HSCompletion
  onClose: () => void
  onSave: (ms: number) => void
}) {
  const today = dateValue(new Date())
  const [value, setValue] = useState(
    row.lastFinishedAt ? dateValue(new Date(row.lastFinishedAt)) : today,
  )
  const save = () => {
    const [y, m, d] = value.split('-').map(Number)
    // Midday, so the day holds in any timezone; never in the future.
    onSave(Math.min(new Date(y, m - 1, d, 12).getTime(), Date.now()))
  }
  return (
    <Modal
      title="When did you finish it?"
      onClose={onClose}
      foot={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!value || value > today} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <p style={{ marginBottom: 12 }}>{row.title}</p>
      <input
        type="date"
        className="fld fin-date"
        aria-label="Date finished"
        max={today}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
    </Modal>
  )
}
