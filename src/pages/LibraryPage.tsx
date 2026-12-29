import { useEffect, useState, useMemo, type CSSProperties } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getAllLibraryItems,
  getSeries,
  getAuthors,
  libraryKeys,
  batchDeleteItems,
  batchScanItems,
  batchQuickMatchItems,
  libraryDownloadUrl,
} from '@/api/libraries'
import { updateAuthor, matchAuthor, renameNarrator } from '@/api/admin'
import { Modal } from '@/components/common/Modal'
import { useToast } from '@/hooks/useToast'
import { useActiveLibrary } from '@/hooks/useActiveLibrary'
import { useMediaProgress } from '@/hooks/useMediaProgress'
import { useMarkFinished } from '@/hooks/useMarkFinished'
import { usePlayer } from '@/hooks/usePlayer'
import { useSettingsStore } from '@/store/settingsStore'
import { useAuthStore } from '@/store/authStore'
import { useIsMobile } from '@/hooks/useMediaQuery'
import type { ABSLibraryItem, ABSSeries } from '@/api/types'
import { BookTile } from '@/components/library/BookTile'
import { SeriesCard } from '@/components/library/SeriesCard'
import { audibleKeys, fetchSeriesGapSummaries, type SeriesGapSummary } from '@/api/audible'
import { AzJumpRail } from '@/components/library/AzJumpRail'
import { letterOf } from '@/lib/letterBucket'
import { BatchEditModal } from '@/components/library/BatchEditModal'
import { AddToListModal } from '@/components/library/AddToListModal'
import { PodcastsGrid } from '@/pages/PodcastsGrid'
import { Cover, tintFor } from '@/components/common/Cover'
import { Dropdown, MItem } from '@/components/common/Dropdown'
import { useReadAlongBooks } from '@/hooks/useReadAlongBooks'
import { READ_ALONG_GOLD } from '@hearthshelf/core'
import { Icon } from '@/components/common/Icon'
import { LoadingSpinner } from '@/components/common/LoadingSpinner'
import { ErrorState } from '@/components/common/ErrorState'
import { DuplicateEntriesNotice } from '@/components/config/DuplicateEntriesNotice'
import {
  LibraryFilterMenu,
  LibrarySortMenu,
  type ProgFilter,
} from '@/components/library/LibraryFilters'
import { applyLibraryFilter, ebookFormatOf, type LibrarySort } from '@/lib/libraryFilters'
import { useUrlPrefs } from '@/hooks/useUrlPrefs'

type Tab = 'books' | 'series' | 'authors' | 'narrators'
const isTab = (v: string | null | undefined): v is Tab =>
  v === 'books' || v === 'series' || v === 'authors' || v === 'narrators'
type View = 'grid' | 'list'

// Address keys for the library's filters and sorts, with their defaults.
const LIBRARY_PREFS = {
  filter: 'all',
  progress: 'all',
  sort: 'Title',
  desc: '0',
  seriesSort: 'Name',
  peopleSort: 'Books',
}

const VIEW_KEY = 'hearthshelf:libraryView'
const SCALE_KEY = 'hearthshelf:libraryScale'
const SCALE_MIN = 120
const SCALE_MAX = 240
const SCALE_DEFAULT = 168
// Below this tile size the grid switches to the denser "compact" caption layout.
const COMPACT_BELOW = 150

interface DerivedPerson {
  name: string
  count: number
  cv: string
  initials: string
}

function initialsOf(name: string): string {
  // First letters of the first and last meaningful name parts (handles dotted
  // initials like "J.N. Chaney" -> "JC").
  const letters = name.match(/[A-Za-z]/g) ?? []
  const parts = name.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    const first = parts[0].match(/[A-Za-z]/)?.[0] ?? ''
    const last = parts[parts.length - 1].match(/[A-Za-z]/)?.[0] ?? ''
    return (first + last).toUpperCase()
  }
  return letters.slice(0, 2).join('').toUpperCase()
}

export function LibraryPage() {
  const followsAudio = useReadAlongBooks()
  // /library/series and /library/<libraryId>/series: a tab name in the first
  // slot is the tab, not a library (library ids are UUIDs).
  const { libraryId: firstSegment, tab: secondSegment } = useParams()
  const libraryId = isTab(firstSegment) ? undefined : firstSegment
  const tabSegment = isTab(firstSegment) ? firstSegment : secondSegment
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const narratorFilter = params.get('narrator')
  const genreParam = params.get('genre')
  const { active, activeId } = useActiveLibrary(libraryId)
  const progressById = useMediaProgress()
  const { markFinished, isPending: marking } = useMarkFinished()
  const { playItem } = usePlayer()
  const fill = useSettingsStore((s) => s.libraryFill)
  const setFill = (v: boolean) => useSettingsStore.getState().set('libraryFill', v)
  const isMobile = useIsMobile()

  const tab: Tab = isTab(tabSegment) ? tabSegment : 'books'
  // The tab is part of the address (/library/series), not page state, so Back
  // from a series or author returns to the tab it was opened from.
  const tabBase = libraryId ? `/library/${libraryId}` : '/library'
  const tabPath = (id: Tab) => (id === 'books' ? tabBase : `${tabBase}/${id}`)
  const setTab = (id: Tab, opts?: { replace?: boolean }) => {
    const search = params.toString()
    navigate({ pathname: tabPath(id), search: search ? `?${search}` : '' }, opts)
  }
  // Older links carried the tab as ?tab=series; move it into the path.
  const legacyTab = params.get('tab')
  useEffect(() => {
    if (!legacyTab) return
    const rest = new URLSearchParams(params)
    rest.delete('tab')
    const search = rest.toString()
    navigate(
      {
        pathname: tabPath(isTab(legacyTab) ? legacyTab : 'books'),
        search: search ? `?${search}` : '',
      },
      { replace: true },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legacyTab])
  const [mSearch, setMSearch] = useState('')
  // Filters and sorts live in the address (bookmarkable) and are remembered
  // in the browser - see useUrlPrefs.
  const prefs = useUrlPrefs(LIBRARY_PREFS, 'hearthshelf:libraryPrefs')
  const prog = prefs.get('progress') as ProgFilter
  const setProg = (v: ProgFilter) => prefs.set('progress', v)
  // Unified "group|value" filter (genre/author/narrator/series/decade/...).
  // A deep link's ?genre= / ?narrator= applies until the user picks a filter.
  const filter =
    (genreParam && `genres|${genreParam}`) ||
    (narratorFilter && `narrators|${narratorFilter}`) ||
    prefs.get('filter')
  const setFilter = (v: string) => {
    prefs.set('filter', v)
    prefs.drop('genre')
    prefs.drop('narrator')
  }
  const sort = prefs.get('sort') as LibrarySort
  const setSort = (v: LibrarySort) => prefs.set('sort', v)
  const desc = prefs.get('desc') === '1'
  const setDesc = (v: boolean) => prefs.set('desc', v ? '1' : '0')
  const [view, setView] = useState<View>(() => {
    const v = localStorage.getItem(VIEW_KEY)
    // Legacy "compact" collapses into the grid view (now driven by the slider).
    return v === 'list' ? 'list' : 'grid'
  })
  const [gridScale, setGridScale] = useState<number>(() => {
    const s = Number(localStorage.getItem(SCALE_KEY))
    return s >= SCALE_MIN && s <= SCALE_MAX ? s : SCALE_DEFAULT
  })
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [batchEditing, setBatchEditing] = useState(false)
  const sSort = prefs.get('seriesSort') as 'Name' | 'Books'
  const setSSort = (v: 'Name' | 'Books') => prefs.set('seriesSort', v)
  const pSort = prefs.get('peopleSort') as 'Name' | 'Books'
  const setPSort = (v: 'Name' | 'Books') => prefs.set('peopleSort', v)

  // Author/narrator edit modal state
  type EditTarget =
    { id: string; name: string; type: 'author' } | { name: string; type: 'narrator' }
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null)
  const [editName, setEditName] = useState('')
  const [editBusy, setEditBusy] = useState(false)
  const [matchingId, setMatchingId] = useState<string | null>(null)

  const setViewPersist = (v: View) => {
    setView(v)
    localStorage.setItem(VIEW_KEY, v)
  }
  const setScalePersist = (s: number) => {
    setGridScale(s)
    localStorage.setItem(SCALE_KEY, String(s))
  }
  // Mobile is always compact (the cover-size slider is hidden there).
  const isCompact = isMobile || gridScale < COMPACT_BELOW

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: libraryKeys.allItems(activeId ?? ''),
    queryFn: () => getAllLibraryItems(activeId as string),
    enabled: activeId !== null,
    staleTime: 2 * 60 * 1000,
  })

  const { data: seriesData } = useQuery({
    queryKey: libraryKeys.series(activeId ?? ''),
    queryFn: () => getSeries(activeId as string, 0, 1000),
    enabled: activeId !== null && tab === 'series',
    staleTime: 2 * 60 * 1000,
  })

  // Author name -> ID, so book tiles can link the author byline to the author
  // page (library items only carry the author name, not the ID).
  const { data: authorsData } = useQuery({
    queryKey: libraryKeys.authors(activeId ?? ''),
    queryFn: () => getAuthors(activeId as string),
    enabled: activeId !== null,
    staleTime: 5 * 60 * 1000,
  })
  const authorIdByName = useMemo(() => {
    const map = new Map<string, string>()
    for (const a of authorsData?.authors ?? []) map.set(a.name, a.id)
    return map
  }, [authorsData])

  // ABS image endpoint takes the bearer token as a query param (same as covers).
  const token = useAuthStore((s) => s.token)
  const authImgParams = token ? `?token=${encodeURIComponent(token)}` : ''

  const { toast, show } = useToast()
  const qc = useQueryClient()

  const allItems = useMemo(() => data?.results ?? [], [data])

  // Filter + sort the books client-side. The progress segment (prog) and the
  // unified filter menu stack; both narrow the list.
  const books = useMemo(() => {
    let list = allItems
    if (prog !== 'all') {
      list = list.filter((it) => {
        const p = progressById.get(it.id)
        if (prog === 'finished') return p?.isFinished
        if (prog === 'in-progress') return p && !p.isFinished && p.progress > 0
        if (prog === 'not-started') return !p || p.progress === 0
        return true
      })
    }
    list = applyLibraryFilter(list, filter, (id) => progressById.get(id), followsAudio)

    const lastName = (n: string) => n.trim().split(/\s+/).pop() ?? n
    const cmp: Record<LibrarySort, (a: ABSLibraryItem, b: ABSLibraryItem) => number> = {
      Title: (a, b) =>
        (a.media.metadata.titleIgnorePrefix || a.media.metadata.title || '').localeCompare(
          b.media.metadata.titleIgnorePrefix || b.media.metadata.title || '',
        ),
      Author: (a, b) => a.media.metadata.authorName.localeCompare(b.media.metadata.authorName),
      'Author (Last, First)': (a, b) =>
        lastName(a.media.metadata.authorName).localeCompare(lastName(b.media.metadata.authorName)),
      'Published Year': (a, b) =>
        Number(a.media.metadata.publishedYear ?? 0) - Number(b.media.metadata.publishedYear ?? 0),
      'Date Added': (a, b) => a.addedAt - b.addedAt,
      Duration: (a, b) => (a.media.duration ?? 0) - (b.media.duration ?? 0),
      Size: (a, b) => (a.media.size ?? 0) - (b.media.size ?? 0),
      Progress: (a, b) =>
        (progressById.get(a.id)?.progress ?? 0) - (progressById.get(b.id)?.progress ?? 0),
      Random: () => 0,
    }
    const sorted = [...list].sort(cmp[sort])
    if (sort === 'Random') {
      // Deterministic-per-render shuffle so repeated renders are stable but the
      // order is mixed.
      for (let i = sorted.length - 1; i > 0; i--) {
        const j = Math.floor((((i * 9301 + 49297) % 233280) / 233280) * (i + 1))
        const tmp = sorted[i]
        sorted[i] = sorted[j]
        sorted[j] = tmp
      }
    }
    if (desc) sorted.reverse()
    return sorted
  }, [allItems, prog, filter, sort, desc, progressById, followsAudio])

  // Derive authors / narrators from the full item set.
  const derivePeople = (field: 'authorName' | 'narratorName'): DerivedPerson[] => {
    const map = new Map<string, { count: number; cv: string }>()
    for (const it of allItems) {
      const raw = it.media.metadata[field]
      if (!raw) continue
      for (const name of raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)) {
        const cur = map.get(name)
        if (cur) cur.count++
        else map.set(name, { count: 1, cv: tintFor(it.media.metadata.title ?? name) })
      }
    }
    return [...map.entries()].map(([name, v]) => ({
      name,
      count: v.count,
      cv: v.cv,
      initials: initialsOf(name),
    }))
  }
  const authors = useMemo(() => derivePeople('authorName'), [allItems])
  const narrators = useMemo(() => derivePeople('narratorName'), [allItems])

  const sortedAuthors = useMemo(() => {
    const a = [...authors]
    a.sort(pSort === 'Name' ? (x, y) => x.name.localeCompare(y.name) : (x, y) => y.count - x.count)
    return a
  }, [authors, pSort])
  const sortedNarrators = useMemo(() => {
    const a = [...narrators]
    a.sort(pSort === 'Name' ? (x, y) => x.name.localeCompare(y.name) : (x, y) => y.count - x.count)
    return a
  }, [narrators, pSort])

  // Gap counts for every swept series, in ONE request. Only on the series tab;
  // absent series render without a badge (see fetchSeriesGapSummaries).
  const { data: gapData } = useQuery({
    queryKey: audibleKeys.seriesSummary(),
    queryFn: fetchSeriesGapSummaries,
    enabled: tab === 'series',
    staleTime: 10 * 60 * 1000,
  })
  const gapById = useMemo(() => {
    const map = new Map<string, SeriesGapSummary>()
    for (const g of gapData ?? []) map.set(g.seriesId, g)
    return map
  }, [gapData])

  const seriesList = useMemo(() => {
    const list: ABSSeries[] = [...(seriesData?.results ?? [])]
    list.sort(
      sSort === 'Name'
        ? (a, b) => a.name.localeCompare(b.name)
        : (a, b) => (b.books?.length ?? 0) - (a.books?.length ?? 0),
    )
    return list
  }, [seriesData, sSort])

  // Multi-select
  const anySelected = selected.size > 0
  const toggleSel = (id: string) =>
    setSelected((s) => {
      const n = new Set(s)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })
  const clearSel = () => setSelected(new Set())
  const selectAll = () => setSelected(new Set(books.map((b) => b.id)))

  // --- Batch toolbar actions (Add to… + More) ---
  const [batchAdding, setBatchAdding] = useState(false)
  const user = useAuthStore((s) => s.user)
  const isAdmin = user?.type === 'admin' || user?.type === 'root'
  const canDelete = isAdmin
  const canUpdate = isAdmin

  const reloadItems = () => {
    if (activeId) qc.invalidateQueries({ queryKey: libraryKeys.allItems(activeId) })
  }
  const batchAction = async (fn: (ids: string[]) => Promise<void>, done: string) => {
    const ids = [...selected]
    if (!ids.length) return
    await fn(ids)
    show(done)
    reloadItems()
    clearSel()
  }
  const batchDelete = () => {
    const ids = [...selected]
    if (!ids.length) return
    if (
      !window.confirm(
        `Delete ${ids.length} book${ids.length === 1 ? '' : 's'}? Files are removed from disk.`,
      )
    )
      return
    void batchAction(batchDeleteItems, `Deleted ${ids.length} book${ids.length === 1 ? '' : 's'}`)
  }
  const batchDownloadHref =
    activeId && selected.size ? libraryDownloadUrl(activeId, [...selected]) : undefined
  const switchTab = (id: Tab) => {
    // Tapping the tab you're already on scrolls back to the top of the list.
    if (id === tab) {
      document.querySelector('.content')?.scrollTo({ top: 0, behavior: 'smooth' })
      return
    }
    clearSel()
    setTab(id)
  }

  const openEdit = (target: EditTarget) => {
    setEditTarget(target)
    setEditName(target.name)
  }
  const closeEdit = () => {
    setEditTarget(null)
    setEditName('')
  }

  const submitEdit = async () => {
    if (!editTarget || !editName.trim() || editName.trim() === editTarget.name) {
      closeEdit()
      return
    }
    setEditBusy(true)
    try {
      if (editTarget.type === 'author') {
        await updateAuthor(editTarget.id, { name: editName.trim() })
        show('Author updated')
      } else {
        if (!activeId) return
        await renameNarrator(activeId, editTarget.name, editName.trim())
        show('Narrator renamed')
      }
      if (activeId) {
        qc.invalidateQueries({ queryKey: libraryKeys.authors(activeId) })
        qc.invalidateQueries({ queryKey: libraryKeys.allItems(activeId) })
      }
    } catch {
      show('Update failed')
    } finally {
      setEditBusy(false)
      closeEdit()
    }
  }

  const doMatchAuthor = async (id: string, name: string) => {
    setMatchingId(id)
    try {
      const res = await matchAuthor(id, name)
      show(res.updated ? 'Author photo matched' : 'No match found')
      if (activeId) qc.invalidateQueries({ queryKey: libraryKeys.authors(activeId) })
    } catch {
      show('Match failed')
    } finally {
      setMatchingId(null)
    }
  }

  // Narrator/author detail pages are Phase 2; for now a card click just lands
  // the user in the Books grid with filters cleared.
  const goBooks = () => {
    setFilter('all')
    setProg('all')
    setSort('Title')
    setDesc(false)
    setTab('books')
  }

  // Podcast-type libraries render the shows grid instead of the book tabs.
  if (active?.mediaType === 'podcast' && activeId) {
    return <PodcastsGrid libraryId={activeId} />
  }

  const TABS: { id: Tab; icon: string; label: string; n: number }[] = [
    { id: 'books', icon: 'grid_view', label: 'Books', n: data?.total ?? allItems.length },
    { id: 'series', icon: 'auto_stories', label: 'Series', n: seriesData?.total ?? 0 },
    { id: 'authors', icon: 'person', label: 'Authors', n: authors.length },
    { id: 'narrators', icon: 'mic', label: 'Narrators', n: narrators.length },
  ]

  return (
    <div
      className="page fade-in"
      style={
        fill && !isMobile
          ? {
              paddingTop: 24,
              maxWidth: 'none',
              paddingLeft: 'var(--s6)',
              paddingRight: 'var(--s6)',
            }
          : isMobile
            ? {}
            : { paddingTop: 24 }
      }
    >
      <div className="page-head lib-head">
        <div className="lib-head-titles">
          <div className="eyebrow">Your collection</div>
          <h1 className="title-xl">
            {active?.name ?? 'Library'}
            <span className="lib-count">
              {tab === 'books' && `${books.length} of ${data?.total ?? allItems.length} books`}
              {tab === 'series' && `${seriesList.length} series`}
              {tab === 'authors' && `${authors.length} authors`}
              {tab === 'narrators' && `${narrators.length} narrators`}
            </span>
          </h1>
        </div>
        {tab === 'books' && !anySelected && (
          <div className="lib-controls">
            <LibraryFilterMenu
              items={allItems}
              filter={filter}
              setFilter={setFilter}
              prog={prog}
              setProg={setProg}
            />
            <LibrarySortMenu
              sort={sort}
              desc={desc}
              setSort={setSort}
              toggleDesc={() => setDesc(!desc)}
            />
            {(filter !== 'all' || prog !== 'all') && (
              <button
                className="pill pill-sm"
                onClick={() => {
                  setFilter('all')
                  setProg('all')
                }}
                title="Clear all filters"
              >
                <Icon name="filter_alt_off" />
              </button>
            )}
          </div>
        )}
      </div>

      {isMobile && (
        <form
          className="ab-search lib-search"
          onSubmit={(e) => {
            e.preventDefault()
            const v = mSearch.trim()
            if (v) navigate(`/search?q=${encodeURIComponent(v)}`)
          }}
        >
          <Icon name="search" />
          <input
            value={mSearch}
            onChange={(e) => setMSearch(e.target.value)}
            placeholder={`Search ${active?.name ?? 'library'}...`}
            aria-label="Search library"
          />
        </form>
      )}

      {/* Admins clean up under Server > Libraries; listeners an admin trusted with it do it here. */}
      {!isAdmin && <DuplicateEntriesNotice />}

      <div className="qv-tabs">
        {TABS.map((tb) => (
          <button
            key={tb.id}
            className={'qv-tab' + (tab === tb.id ? ' on' : '')}
            onClick={() => switchTab(tb.id)}
          >
            <Icon name={tb.icon} fill={tab === tb.id} />
            <span>{tb.label}</span>
            <span className="qv-count">{tb.n}</span>
          </button>
        ))}
      </div>

      {isLoading && <LoadingSpinner className="py-12" label="Loading library..." />}
      {isError && <ErrorState message="Could not load this library." onRetry={refetch} />}

      {/* ---- Books ---- */}
      {tab === 'books' && data && (
        <>
          {anySelected ? (
            <div className="toolbar2 sel-bar">
              <button className="pill" onClick={clearSel} title="Clear selection">
                <Icon name="close" />
              </button>
              <span className="count-badge" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                {selected.size} selected
              </span>
              {selected.size < books.length && (
                <button className="pill" onClick={selectAll}>
                  Select all {books.length}
                </button>
              )}
              <div className="tb-spacer" />
              <button
                className="pill"
                disabled={marking}
                onClick={() => {
                  const ids = [...selected]
                  const allFinished = ids.every((id) => progressById.get(id)?.isFinished)
                  void markFinished(ids, !allFinished).then(clearSel)
                }}
              >
                <Icon name="task_alt" />{' '}
                {[...selected].every((id) => progressById.get(id)?.isFinished)
                  ? 'Mark not finished'
                  : 'Mark finished'}
              </button>
              <button className="pill" onClick={() => setBatchEditing(true)}>
                <Icon name="edit" /> Edit
              </button>
              <button className="pill" onClick={() => setBatchAdding(true)}>
                <Icon name="playlist_add" /> Add to…
              </button>
              <Dropdown icon="more_horiz" label="More">
                {batchDownloadHref && (
                  <a className="mp-item" href={batchDownloadHref} target="_blank" rel="noreferrer">
                    <Icon name="download" /> Download
                  </a>
                )}
                {canUpdate && (
                  <>
                    <MItem
                      icon="auto_fix_high"
                      label="Quick match"
                      onClick={() =>
                        void batchAction(
                          (ids) => batchQuickMatchItems(ids),
                          `Matching ${selected.size} book${selected.size === 1 ? '' : 's'}…`,
                        )
                      }
                    />
                    <MItem
                      icon="sync"
                      label="Re-scan"
                      onClick={() =>
                        void batchAction(
                          batchScanItems,
                          `Re-scanning ${selected.size} book${selected.size === 1 ? '' : 's'}…`,
                        )
                      }
                    />
                  </>
                )}
                {canDelete && (
                  <>
                    <div className="mp-sep" />
                    <MItem icon="delete" label="Delete" danger onClick={batchDelete} />
                  </>
                )}
              </Dropdown>
            </div>
          ) : isMobile ? null : (
            <div className="toolbar2">
              <div className="tb-spacer" />
              {!isMobile && (
                <button
                  className={'pill' + (fill ? ' on' : '')}
                  onClick={() => setFill(!fill)}
                  title={fill ? 'Full width' : 'Boxed'}
                >
                  <Icon name={fill ? 'width_full' : 'width_normal'} />{' '}
                  {fill ? 'Full width' : 'Boxed'}
                </button>
              )}
              {!isMobile && view === 'grid' && (
                <div className="scale-ctl" title="Cover size">
                  <Icon name="photo_size_select_small" />
                  <div className="scale-track-wrap">
                    <input
                      type="range"
                      min={SCALE_MIN}
                      max={SCALE_MAX}
                      step={4}
                      value={gridScale}
                      onChange={(e) => setScalePersist(Number(e.target.value))}
                      aria-label="Cover size"
                    />
                    <span
                      className="scale-tick"
                      style={{
                        left: ((SCALE_DEFAULT - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)) * 100 + '%',
                      }}
                    />
                    <span
                      className="scale-bubble"
                      style={{
                        left: ((gridScale - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)) * 100 + '%',
                      }}
                    >
                      {gridScale === SCALE_DEFAULT ? 'Default' : `${gridScale}px`}
                    </span>
                  </div>
                  <Icon name="photo_size_select_large" />
                </div>
              )}
              {!isMobile && (
                <div className="seg-view">
                  {(
                    [
                      ['grid', 'grid_view'],
                      ['list', 'view_list'],
                    ] as [View, string][]
                  ).map(([v, ic]) => (
                    <button
                      key={v}
                      className={view === v ? 'on' : ''}
                      onClick={() => setViewPersist(v)}
                      title={v}
                    >
                      <Icon name={ic} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {books.length === 0 && (
            <div className="empty-state">
              <Icon name="filter_alt_off" />
              <h3>No results for filter</h3>
              <p>Nothing in this library matches the active filter.</p>
              <button
                className="btn-sm btn-ghost"
                style={{ margin: '0 auto' }}
                onClick={() => {
                  setProg('all')
                  setFilter('all')
                }}
              >
                Clear filter
              </button>
            </div>
          )}

          {books.length > 0 &&
            (view === 'list' ? (
              <div className={'lib-list' + (anySelected ? ' selecting' : '')}>
                {books.map((b) => {
                  const p = progressById.get(b.id)
                  const m = b.media.metadata
                  const hours = b.media.duration ? Math.round(b.media.duration / 360) / 10 : 0
                  return (
                    <div
                      className={'ll-row' + (selected.has(b.id) ? ' sel' : '')}
                      key={b.id}
                      data-cv={tintFor(m.title ?? 'Untitled')}
                      onClick={() => (anySelected ? toggleSel(b.id) : navigate(`/book/${b.id}`))}
                    >
                      <Cover
                        itemId={b.id}
                        title={m.title ?? 'Untitled'}
                        fs={5}
                        overlay={
                          <button
                            className={'b-check' + (selected.has(b.id) ? ' on' : '')}
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleSel(b.id)
                            }}
                          >
                            <Icon
                              name="check"
                              fill
                              style={{ opacity: selected.has(b.id) ? 1 : 0 }}
                            />
                          </button>
                        }
                      />
                      <div style={{ minWidth: 0 }}>
                        <div className="ll-title">
                          {m.title}
                          {ebookFormatOf(b) && (
                            <span
                              className="ll-ebook"
                              title={`${ebookFormatOf(b)} ebook${followsAudio.has(b.id) ? ' that follows the audio' : ''}`}
                              style={
                                followsAudio.has(b.id) ? { color: READ_ALONG_GOLD } : undefined
                              }
                            >
                              <Icon name="auto_stories" fill />
                              {ebookFormatOf(b)}
                            </span>
                          )}
                        </div>
                        <div className="ll-sub">
                          {m.authorName}
                          {m.narratorName && ` · ${m.narratorName}`}
                        </div>
                      </div>
                      <span className="ll-col">
                        {m.genres[0] ?? ''} {m.publishedYear ? `· ${m.publishedYear}` : ''}
                      </span>
                      {p && p.progress > 0 && !p.isFinished ? (
                        <div className="ll-prog">
                          <div className="prog-line">
                            <i style={{ width: p.progress * 100 + '%' }} />
                          </div>
                          <span>{Math.round(p.progress * 100)}%</span>
                        </div>
                      ) : (
                        <span className="ll-col mono" style={{ fontFamily: 'var(--font-mono)' }}>
                          {p?.isFinished ? 'Finished' : `${hours}h`}
                        </span>
                      )}
                      <button
                        className="ll-play"
                        onClick={(e) => {
                          e.stopPropagation()
                          void playItem(b.id)
                        }}
                      >
                        <Icon name="play_arrow" fill />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div
                className={
                  'lib-grid' + (isCompact ? ' compact' : '') + (anySelected ? ' selecting' : '')
                }
                style={{ '--tile': `${gridScale}px` } as CSSProperties}
              >
                {books.map((b) => {
                  const p = progressById.get(b.id)
                  return (
                    <BookTile
                      key={b.id}
                      item={b}
                      fs={Math.round(gridScale / 11.2)}
                      progress={p?.progress ?? 0}
                      finished={p?.isFinished}
                      compact={isCompact}
                      selected={selected.has(b.id)}
                      anySelected={anySelected}
                      onToggleSelect={() => toggleSel(b.id)}
                      authorId={authorIdByName.get(b.media.metadata.authorName)}
                      onToast={show}
                    />
                  )
                })}
              </div>
            ))}
        </>
      )}

      {/* ---- Series ---- */}
      {tab === 'series' && (
        <>
          <div className="toolbar2">
            <div className="tb-spacer" />
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Sort</span>
            <div className="seg">
              {(['Name', 'Books'] as const).map((o) => (
                <button key={o} className={sSort === o ? 'on' : ''} onClick={() => setSSort(o)}>
                  {o}
                </button>
              ))}
            </div>
          </div>
          <div className="series-grid">
            {seriesList.map((s) => (
              <SeriesCard key={s.id} series={s} gap={gapById.get(s.id)} />
            ))}
          </div>
        </>
      )}

      {/* ---- Authors / Narrators ---- */}
      {(tab === 'authors' || tab === 'narrators') && (
        <>
          <div className="toolbar2">
            {!isMobile && (
              <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                {tab === 'authors' ? 'Hover to edit or match author photo' : 'Hover to rename'}
              </span>
            )}
            <div className="tb-spacer" />
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Sort</span>
            <div className="seg">
              {(['Name', 'Books'] as const).map((o) => (
                <button key={o} className={pSort === o ? 'on' : ''} onClick={() => setPSort(o)}>
                  {o}
                </button>
              ))}
            </div>
          </div>
          {(() => {
            const list = tab === 'authors' ? sortedAuthors : sortedNarrators
            const seen = new Set<string>()
            const showRail = isMobile && pSort === 'Name'
            return (
              <div className={'az-wrap' + (showRail ? ' has-rail' : '')}>
                <div className="author-grid">
                  {list.map((p) => {
                    const letter = letterOf(p.name)
                    let dataLetter: string | undefined
                    if (pSort === 'Name' && !seen.has(letter)) {
                      seen.add(letter)
                      dataLetter = letter
                    }
                    const authorId = tab === 'authors' ? authorIdByName.get(p.name) : undefined
                    const isMatching = authorId ? matchingId === authorId : false
                    return (
                      <div
                        className="author-card"
                        key={p.name}
                        data-cv={p.cv}
                        data-letter={dataLetter}
                        onClick={() => {
                          if (tab === 'narrators') return goBooks()
                          if (authorId) navigate(`/author/${authorId}`)
                        }}
                      >
                        <div
                          className={'author-av' + (tab === 'narrators' ? ' nar-av-lg' : '')}
                          style={{
                            background: `linear-gradient(150deg, ${p.cv}, color-mix(in oklab, ${p.cv} 45%, #000))`,
                          }}
                        >
                          {tab === 'authors' && authorId ? (
                            <img
                              className="author-photo"
                              src={`/abs-api/api/authors/${authorId}/image${authImgParams}`}
                              alt={p.name}
                              loading="lazy"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none'
                              }}
                            />
                          ) : null}
                          {p.initials}
                          {tab === 'narrators' && (
                            <span className="nar-mic">
                              <Icon name="mic" fill />
                            </span>
                          )}
                          {/* Hover action overlay — sits on top of the avatar */}
                          {isAdmin && !isMobile && (
                            <div className="author-av-actions" onClick={(e) => e.stopPropagation()}>
                              <button
                                className="av-action-btn"
                                title="Rename / merge"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  if (tab === 'authors') {
                                    if (authorId)
                                      openEdit({ id: authorId, name: p.name, type: 'author' })
                                  } else {
                                    openEdit({ name: p.name, type: 'narrator' })
                                  }
                                }}
                              >
                                <Icon name="edit" />
                              </button>
                              {tab === 'authors' && authorId && (
                                <button
                                  className="av-action-btn"
                                  title="Match author photo"
                                  disabled={isMatching}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void doMatchAuthor(authorId, p.name)
                                  }}
                                >
                                  <Icon name={isMatching ? 'progress_activity' : 'auto_fix_high'} />
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="author-name">{p.name}</div>
                        <div className="author-books">
                          {p.count} {p.count === 1 ? 'book' : 'books'}
                        </div>
                      </div>
                    )
                  })}
                </div>
                {showRail && <AzJumpRail names={list.map((p) => p.name)} />}
              </div>
            )
          })()}
        </>
      )}

      {batchEditing && activeId && (
        <BatchEditModal
          ids={[...selected]}
          items={books.filter((b) => selected.has(b.id))}
          libraryId={activeId}
          onClose={() => setBatchEditing(false)}
          onDone={() => {
            setBatchEditing(false)
            clearSel()
          }}
        />
      )}
      {batchAdding && activeId && (
        <AddToListModal
          libraryItemIds={[...selected]}
          libraryId={activeId}
          onClose={() => setBatchAdding(false)}
          onToast={(msg) => {
            show(msg)
            setBatchAdding(false)
            clearSel()
          }}
        />
      )}
      {toast && (
        <div className="p-toast">
          <Icon name="check_circle" fill /> {toast}
        </div>
      )}

      {/* ---- Author / Narrator edit modal ---- */}
      {editTarget && (
        <Modal
          title={editTarget.type === 'author' ? 'Rename author' : 'Rename narrator'}
          onClose={closeEdit}
          foot={
            <>
              <span />
              <button className="btn-sm btn-ghost" onClick={closeEdit}>
                Cancel
              </button>
              <button
                className="btn-sm btn-primary"
                disabled={editBusy || !editName.trim() || editName.trim() === editTarget.name}
                onClick={() => void submitEdit()}
              >
                {editBusy ? 'Saving…' : 'Save'}
              </button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s4)' }}>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>
              {editTarget.type === 'author'
                ? 'Renaming to an existing author name will merge them together.'
                : 'This renames the narrator across all books in this library.'}
            </p>
            <input
              className="fld"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitEdit()
              }}
              placeholder="Name"
              autoFocus
            />
          </div>
        </Modal>
      )}
    </div>
  )
}
