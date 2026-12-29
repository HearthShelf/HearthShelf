import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  readAlongSetup,
  readAlongSetupKey,
  type ReadAlongProgress,
  type ReadAlongSetup,
} from '@/api/readAlongSetup'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Icon } from '@/components/common/Icon'
import { LoadingSpinner } from '@/components/common/LoadingSpinner'

const ADD_ERRORS: Record<string, string> = {
  no_library_access:
    'HearthShelf could not get access to your library. Sign out, sign back in as an admin, and try again.',
  still_stopping: 'It is still stopping. Try again in a moment.',
}

const FAILED_REASONS: Record<string, string> = {
  no_match: 'The ebook and the recording are not the same text',
  language: 'Only English books work for now',
  ebook: 'The ebook could not be opened (it may be copy-protected)',
  audio: 'The audio files could not be read',
  error: 'Something went wrong while matching it',
}

const STEPS = {
  preparing: 'Opening the book',
  listening: 'Listening to the recording',
  matching: 'Matching it to the page',
}

const plural = (n: number) => `${n} ${n === 1 ? 'book' : 'books'}`

function Working({ progress }: { progress: ReadAlongProgress | null }) {
  const percent = progress?.percent ?? null
  let title = 'Looking for books'
  let detail = 'Finding books that have both an ebook and an audiobook.'
  if (progress?.phase === 'downloading') {
    title = 'Downloading'
    detail = 'This happens once.'
  } else if (progress?.phase === 'syncing') {
    title = progress.title ?? ''
    detail = `${STEPS[progress.step ?? 'preparing']}. ${plural(progress.left ?? 1)} left, including this one.`
  }
  return (
    <div className="cfg-card" style={{ marginBottom: 'var(--s4)' }}>
      <div className="job-name">{title}</div>
      <div className="job-desc">{detail}</div>
      {percent != null && (
        <div
          role="progressbar"
          aria-label={title}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{
            height: 6,
            marginTop: 'var(--s3)',
            borderRadius: 3,
            background: 'var(--border)',
            overflow: 'hidden',
          }}
        >
          <div style={{ width: `${percent}%`, height: '100%', background: 'var(--primary)' }} />
        </div>
      )}
    </div>
  )
}

/** Admin page for Read+Listen: one button adds it, the rest is status. */
export function ConfigReadAlong() {
  const qc = useQueryClient()
  const [removing, setRemoving] = useState(false)
  const { data, isError } = useQuery({
    queryKey: readAlongSetupKey,
    queryFn: () => readAlongSetup(),
    refetchInterval: (q) => (q.state.data?.running ? 2000 : 15_000),
  })
  const act = useMutation({
    mutationFn: readAlongSetup,
    onSuccess: (next: ReadAlongSetup) => qc.setQueryData(readAlongSetupKey, next),
  })

  return (
    <>
      <div className="page-head">
        <div className="eyebrow">Admin</div>
        <h1 className="title-xl">Read+Listen</h1>
        <p className="page-sub">
          Follow the words on the page as the narrator reads them. Works for books that have both an
          EPUB and an audiobook.
        </p>
      </div>

      {isError && !data && (
        <div className="rr-err">
          <Icon name="error" fill /> Could not load this page. Try again in a moment.
        </div>
      )}
      {!data && !isError && <LoadingSpinner className="py-12" label="Loading..." />}

      {data && !data.enabled && (
        <div className="cfg-card">
          {data.unsupported ? (
            <div className="banner info">
              <Icon name="info" />
              {data.unsupported === 'image_outdated'
                ? 'Update HearthShelf to the latest version to use Read+Listen.'
                : 'Read+Listen does not work on this kind of computer.'}
            </div>
          ) : (
            <>
              <p className="job-desc" style={{ marginBottom: 'var(--s4)' }}>
                HearthShelf downloads about {Math.round(data.downloadBytes / 1e6)} MB, then works
                through your library in the background, starting with books people are reading now.
                Everything runs on your own server and your book files are never changed.
              </p>
              <button
                className="btn btn-primary"
                disabled={act.isPending}
                onClick={() => act.mutate('add')}
              >
                <Icon name="add" /> {act.isPending ? 'Adding...' : 'Add Read+Listen'}
              </button>
            </>
          )}
        </div>
      )}

      {act.isError && (
        <div className="rr-err" style={{ marginTop: 'var(--s3)' }}>
          <Icon name="error" fill />{' '}
          {ADD_ERRORS[act.error.message] ?? 'That did not work. Try again in a moment.'}
        </div>
      )}

      {data?.enabled && (
        <>
          {data.running && <Working progress={data.progress} />}
          {data.error && (
            <div className="rr-err" style={{ marginBottom: 'var(--s4)' }}>
              <Icon name="error" fill /> {data.error}
            </div>
          )}
          <div className="cfg-card">
            <div className="job-head">
              <div>
                <div className="job-name">{plural(data.ready)} ready</div>
                <div className="job-desc">
                  Open one in the reader while it plays. New books are picked up within the hour.
                </div>
              </div>
              <button
                className="btn btn-ghost"
                disabled={act.isPending}
                onClick={() => setRemoving(true)}
              >
                Remove
              </button>
            </div>
          </div>

          {data.failed.length > 0 && (
            <>
              <div className="section-head" style={{ marginTop: 'var(--s6)' }}>
                <Icon name="info" />
                <h2>Could not be matched</h2>
              </div>
              <div className="cfg-card">
                {data.failed.map((b) => (
                  <div key={b.id} style={{ marginBottom: 'var(--s3)' }}>
                    <Link to={`/book/${b.id}`} className="job-name">
                      {b.title}
                    </Link>
                    <div className="job-desc">
                      {FAILED_REASONS[b.reason] ?? FAILED_REASONS.error}
                    </div>
                  </div>
                ))}
                <button
                  className="btn btn-ghost"
                  disabled={act.isPending || data.running}
                  onClick={() => act.mutate('retry')}
                >
                  Try these again
                </button>
              </div>
            </>
          )}

          <p className="job-desc" style={{ marginTop: 'var(--s5)' }}>
            Uses the{' '}
            <a
              href="https://gitlab.com/storyteller-platform/storyteller"
              target="_blank"
              rel="noreferrer"
              style={{ textDecoration: 'underline' }}
            >
              Storyteller aligner
            </a>{' '}
            {data.toolVersion} (GPL-3.0), downloaded from that project.
            {data.models.map((m) => (
              <span key={m.name}>
                {' '}
                Speech model: {m.name} by {m.by} ({m.license}
                {m.changed ? ', converted by HearthShelf' : ''}).
              </span>
            ))}
          </p>
        </>
      )}
      {removing && (
        <ConfirmDialog
          title="Remove Read+Listen?"
          message="New books will no longer be matched. Books that are already done keep working."
          confirmLabel="Remove"
          danger
          onConfirm={() => {
            setRemoving(false)
            act.mutate('remove')
          }}
          onClose={() => setRemoving(false)}
        />
      )}
    </>
  )
}
