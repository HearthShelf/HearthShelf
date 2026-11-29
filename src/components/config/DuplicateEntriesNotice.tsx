import { useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { getAllLibraryItems, libraryKeys } from '@/api/libraries'
import { getMe, meKeys } from '@/api/me'
import {
  HsRequestError,
  getHsDuplicates,
  hsDuplicateKeys,
  runHsDuplicateCleanup,
} from '@/api/duplicates'
import type { ABSLibrary } from '@/api/types'
import { useDuplicatesStore } from '@/store/duplicatesStore'
import { cleanUpDuplicates } from '@/lib/duplicates'
import { Icon } from '@/components/common/Icon'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'

interface ShownGroup {
  id: string
  title: string
  author?: string
  entries: number
}

interface Outcome {
  removed: number
  movedPlaces: number
  kept: { title: string; reason: string }[]
  failed: { title: string; reason: string }[]
}

const KEPT_REASON: Record<string, string> = {
  'other-listener-progress':
    "a listener's place is saved only on the extra entry and could not be moved yet. Try again later.",
  'library-mismatch': 'the two entries are in different libraries, so they were left alone.',
}

// "Duplicate entries found": books the server lists twice for one folder.
// Shown to anyone HearthShelf lets clean them up (admins, and listeners an
// admin granted "Clean up duplicate books"). HearthShelf's server does the work
// with its service account, so nobody needs the book server's delete permission.
// Without a service account (slim image) an admin who can delete falls back to
// cleaning up from the browser.
export function DuplicateEntriesNotice({ libraries }: { libraries?: ABSLibrary[] }) {
  const qc = useQueryClient()
  const { data: me } = useQuery({ queryKey: meKeys.me, queryFn: getMe, staleTime: 60 * 1000 })
  const isAdmin = me?.type === 'admin' || me?.type === 'root'
  const hs = useQuery({
    queryKey: hsDuplicateKeys.list,
    queryFn: () => getHsDuplicates(),
    staleTime: 60 * 1000,
    retry: false,
  })
  const serverCan = hs.data?.available === true && hs.data.canCleanUp
  const noServiceAccount = hs.data?.available === false || hs.isError
  const absCanDelete = isAdmin && me?.permissions?.delete === true
  // The old browser-side cleanup reads every user's progress, which only an
  // admin can, and deletes as them, which needs the book server's delete.
  const browserFallback = noServiceAccount && absCanDelete

  const bookLibraries = (libraries ?? []).filter((l) => l.mediaType !== 'podcast')
  // Without the server's list, the browser's own library lists find the groups.
  const lists = useQueries({
    queries: bookLibraries.map((l) => ({
      queryKey: libraryKeys.allItems(l.id),
      queryFn: () => getAllLibraryItems(l.id),
      staleTime: 5 * 60 * 1000,
      enabled: noServiceAccount && isAdmin,
    })),
  })
  const groupsByLibrary = useDuplicatesStore((s) => s.groupsByLibrary)
  const localGroups = Object.values(groupsByLibrary).flat()

  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [error, setError] = useState<string | null>(null)

  const shown: ShownGroup[] = serverCan
    ? (hs.data?.groups ?? []).map((g) => ({
        id: g.keeper.id,
        title: g.keeper.title,
        entries: g.duplicates.length + 1,
      }))
    : localGroups.map((g) => ({
        id: g.keeper.id,
        title: g.keeper.media?.metadata?.title ?? 'Untitled',
        author: g.keeper.media?.metadata?.authorName ?? undefined,
        entries: g.duplicates.length + 1,
      }))

  // Only people who may clean up ever see this.
  const allowed = serverCan || (noServiceAccount && (isAdmin || hs.data?.canCleanUp === true))
  if (!allowed) return null
  if (!shown.length && !outcome) return null
  const canRun = serverCan || browserFallback

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: hsDuplicateKeys.list }),
      qc.invalidateQueries({ queryKey: ['library-all-items'] }),
      qc.invalidateQueries({ queryKey: meKeys.me }),
      qc.invalidateQueries({ queryKey: meKeys.itemsInProgress }),
      qc.invalidateQueries({ queryKey: ['personalized'] }),
    ])

  const runInBrowser = async (): Promise<Outcome> => {
    // Work from a fresh list, never from what was on screen.
    await Promise.all(lists.map((q) => q.refetch()))
    const fresh = Object.values(useDuplicatesStore.getState().groupsByLibrary).flat()
    const titleOf = (id: string) => {
      const g = fresh.find((x) => x.keeper.id === id || x.duplicates.some((d) => d.id === id))
      return g?.keeper.media?.metadata?.title ?? 'A book'
    }
    const res = await cleanUpDuplicates(fresh)
    return {
      removed: res.removed.length,
      movedPlaces: 0,
      kept: res.kept.map((k) => ({
        title: titleOf(k.id),
        reason:
          k.reason === 'other-listener-progress'
            ? "another listener's place is saved only on the extra entry. It moves over the next time they open HearthShelf. Then clean up again."
            : (KEPT_REASON[k.reason] ?? 'it was left alone.'),
      })),
      failed: res.failed.map((id) => ({ title: titleOf(id), reason: 'Try again in a moment.' })),
    }
  }

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      if (serverCan) {
        try {
          const res = await runHsDuplicateCleanup()
          setOutcome({
            removed: res.removed,
            movedPlaces: res.movedPlaces,
            kept: res.kept.map((k) => ({
              title: k.title,
              reason: KEPT_REASON[k.reason] ?? 'it was left alone.',
            })),
            failed: res.failed.map((f) => ({ title: f.title, reason: f.reason })),
          })
        } catch (e) {
          if (e instanceof HsRequestError && e.code === 'no_service_account' && absCanDelete) {
            setOutcome(await runInBrowser())
          } else {
            throw e
          }
        }
      } else {
        setOutcome(await runInBrowser())
      }
      await refresh()
    } catch (e) {
      if (e instanceof HsRequestError && e.status === 403) {
        setError('Your account is not allowed to clean up duplicate books.')
      } else if (e instanceof HsRequestError && e.code === 'no_service_account') {
        setError("HearthShelf's service account is missing, so it can't clean these up.")
      } else {
        setError('Clean up did not finish. Try again in a moment.')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cfg-card" style={{ marginBottom: 'var(--s4)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <Icon name="content_copy" style={{ color: 'var(--accent)' }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600 }}>
            {shown.length
              ? `Duplicate entries found: ${shown.length} ${shown.length === 1 ? 'book is' : 'books are'} listed more than once`
              : 'Duplicate entries cleaned up'}
          </div>
          {shown.length > 0 && (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 2 }}>
              Your server added the same folder twice. HearthShelf already shows each book once.
              Clean up moves everyone's place to the copy that stays and removes the extra entries.
              Your files are not touched.
            </div>
          )}
        </div>
        {shown.length > 0 && canRun && (
          <button
            className="btn-sm btn-primary"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            <Icon name={busy ? 'hourglass_empty' : 'auto_fix_high'} />{' '}
            {busy ? 'Cleaning up...' : 'Clean up'}
          </button>
        )}
      </div>

      {shown.length > 0 && !canRun && (
        <div className="be-warn">
          <Icon name="info" />
          <span>
            Cleaning these up needs HearthShelf's service account, which comes with the all-in-one
            install.{' '}
            {isAdmin
              ? 'You can also turn on Delete for your own account on the server.'
              : 'Ask a server admin to clean them up.'}
          </span>
        </div>
      )}

      {shown.length > 0 && (
        <ul style={{ margin: '10px 0 0 34px', fontSize: 13, color: 'var(--text-muted)' }}>
          {shown.slice(0, 8).map((g) => (
            <li key={g.id}>
              {g.title}
              {g.author ? ` - ${g.author}` : ''}
              {g.entries > 2 ? ` (${g.entries} entries)` : ''}
            </li>
          ))}
          {shown.length > 8 && <li>and {shown.length - 8} more</li>}
        </ul>
      )}

      {outcome && (
        <div style={{ fontSize: 13, marginTop: 10, lineHeight: 1.5 }}>
          <div>
            {outcome.removed > 0
              ? `Removed ${outcome.removed} extra ${outcome.removed === 1 ? 'entry' : 'entries'}.`
              : 'Nothing was removed.'}
            {outcome.movedPlaces > 0 &&
              ` Moved ${outcome.movedPlaces} listening place${outcome.movedPlaces === 1 ? '' : 's'} to the copy that stays.`}
          </div>
          {outcome.kept.map((k, i) => (
            <div className="be-warn" key={`k${i}`}>
              <Icon name="info" />
              <span>
                Kept {k.title}: {k.reason}
              </span>
            </div>
          ))}
          {outcome.failed.map((f, i) => (
            <div className="be-warn" key={`f${i}`}>
              <Icon name="warning" />
              <span>
                Could not remove {f.title}. {f.reason}
              </span>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="be-warn">
          <Icon name="warning" /> {error}
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          title="Clean up duplicate entries?"
          message="Each book keeps one entry. Everyone's listening place and bookmarks move to the entry that stays first. Only the extra entries are removed from the server's list - your files stay where they are."
          confirmLabel="Clean up"
          onConfirm={() => void run()}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  )
}
