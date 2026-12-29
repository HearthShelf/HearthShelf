import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  pluginAction,
  pluginsKey,
  type PluginId,
  type PluginProgress,
  type PluginStatus,
} from '@/api/plugins'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Icon } from '@/components/common/Icon'
import { pluginFailure } from '@/lib/pluginText'

const ABOUT: Record<
  PluginId,
  {
    name: string
    icon: string
    what: string
    adding: string
    ready: (books: string) => string
    readyNote: string
    removing: string
    program: { name: string; url: string; license: string }
  }
> = {
  'read-along': {
    name: 'Read with audio',
    icon: 'auto_stories',
    what: 'Follow the words on the page as the narrator reads them. For books that have both an EPUB and an audiobook.',
    adding:
      'It works through your library in the background, starting with books people are reading now. Your book files are never changed.',
    ready: (books) => `${books} ready`,
    readyNote: 'Open one in the reader while it plays. New books are picked up within the hour.',
    removing: 'New books will no longer be matched. Books that are already done keep working.',
    program: {
      name: 'Storyteller aligner',
      url: 'https://gitlab.com/storyteller-platform/storyteller',
      license: 'GPL-3.0',
    },
  },
  'audio-text': {
    name: 'Audio to text',
    icon: 'edit_note',
    what: 'Makes an ebook for audiobooks that do not have one, by listening to them. Some names will be spelled wrong.',
    adding:
      "It starts with books people listened to in the last month. For any other book, use Make an ebook on the book's page. Each ebook is saved as a new file next to the audiobook. A long book can take an hour or more.",
    ready: (books) => `${books} written`,
    readyNote:
      "For any other book, use Make an ebook on the book's page. Add Read with audio as well to have the words light up as they are read.",
    removing: 'No new ebooks will be made. The ones already in your library stay there.',
    program: {
      name: 'sherpa-onnx',
      url: 'https://github.com/k2-fsa/sherpa-onnx',
      license: 'Apache-2.0',
    },
  },
}

const ADD_ERRORS: Record<string, string> = {
  no_library_access:
    'HearthShelf could not get access to your library. Sign out, sign back in as an admin, and try again.',
  still_stopping: 'It is still stopping. Try again in a moment.',
}

const STEPS = {
  preparing: 'Opening the book',
  listening: 'Listening to the recording',
  matching: 'Matching it to the page',
  saving: 'Saving the ebook',
}

const plural = (n: number) => `${n} ${n === 1 ? 'book' : 'books'}`

function Working({ progress }: { progress: PluginProgress | null }) {
  const percent = progress?.percent ?? null
  let title = 'Looking for books'
  let detail = 'Checking your library.'
  if (progress?.phase === 'downloading') {
    title = 'Downloading'
    detail = 'This happens once.'
  } else if (progress?.phase === 'syncing') {
    title = progress.title ?? ''
    detail = `${STEPS[progress.step ?? 'preparing']}. ${plural(progress.left ?? 1)} left, including this one.`
  }
  return (
    <div style={{ marginTop: 'var(--s4)' }}>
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

/** One plugin: a button to add it, then how it is getting on. */
export function PluginCard({ plugin }: { plugin: PluginStatus }) {
  const qc = useQueryClient()
  const [removing, setRemoving] = useState(false)
  const about = ABOUT[plugin.id]
  const act = useMutation({
    mutationFn: (action: 'add' | 'retry' | 'remove') => pluginAction(plugin.id, action),
    onSuccess: (next) =>
      qc.setQueryData<PluginStatus[]>(pluginsKey, (all) =>
        all?.map((p) => (p.id === next.id ? next : p)),
      ),
  })

  return (
    <section className="cfg-card" aria-label={about.name} style={{ marginBottom: 'var(--s5)' }}>
      <div className="job-head">
        <div>
          <div className="job-name">
            <Icon name={about.icon} /> {about.name}
          </div>
          <div className="job-desc">{about.what}</div>
        </div>
        {plugin.enabled && (
          <button
            className="btn btn-ghost"
            disabled={act.isPending}
            onClick={() => setRemoving(true)}
          >
            Remove
          </button>
        )}
      </div>

      {!plugin.enabled &&
        (plugin.unsupported ? (
          <div className="banner info" style={{ marginTop: 'var(--s4)' }}>
            <Icon name="info" />
            {plugin.unsupported === 'image_outdated'
              ? 'Update HearthShelf to the latest version to use this.'
              : 'This does not work on this kind of computer.'}
          </div>
        ) : (
          <>
            <p className="job-desc" style={{ margin: 'var(--s3) 0 var(--s4)' }}>
              Downloads about {Math.round(plugin.downloadBytes / 1e6)} MB. {about.adding}
            </p>
            <button
              className="btn btn-primary"
              disabled={act.isPending}
              onClick={() => act.mutate('add')}
            >
              <Icon name="add" /> {act.isPending ? 'Adding...' : `Add ${about.name}`}
            </button>
          </>
        ))}

      {act.isError && (
        <div className="rr-err" style={{ marginTop: 'var(--s3)' }}>
          <Icon name="error" fill />{' '}
          {ADD_ERRORS[act.error.message] ?? 'That did not work. Try again in a moment.'}
        </div>
      )}

      {plugin.enabled && (
        <>
          {plugin.running && <Working progress={plugin.progress} />}
          {plugin.error && (
            <div className="rr-err" style={{ marginTop: 'var(--s4)' }}>
              <Icon name="error" fill /> {plugin.error}
            </div>
          )}
          <div style={{ marginTop: 'var(--s4)' }}>
            <div className="job-name">{about.ready(plural(plugin.ready))}</div>
            <div className="job-desc">{about.readyNote}</div>
          </div>
          {plugin.failed.length > 0 && (
            <div style={{ marginTop: 'var(--s4)' }}>
              <div className="job-name">Could not be done</div>
              {plugin.failed.map((b) => (
                <div key={b.id} className="job-desc" style={{ marginTop: 'var(--s2)' }}>
                  <Link to={`/book/${b.id}`} style={{ textDecoration: 'underline' }}>
                    {b.title || 'Untitled'}
                  </Link>
                  : {pluginFailure(b.reason)}
                </div>
              ))}
              <button
                className="btn btn-ghost"
                style={{ marginTop: 'var(--s3)' }}
                disabled={act.isPending || plugin.running}
                onClick={() => act.mutate('retry')}
              >
                Try these again
              </button>
            </div>
          )}
        </>
      )}

      <p className="job-desc" style={{ marginTop: 'var(--s4)', fontSize: 12 }}>
        Uses{' '}
        <a
          href={about.program.url}
          target="_blank"
          rel="noreferrer"
          style={{ textDecoration: 'underline' }}
        >
          {about.program.name}
        </a>{' '}
        {plugin.toolVersion} ({about.program.license})
        {plugin.models.map((m) => (
          <span key={m.name}>
            {' '}
            and the speech model {m.name} by {m.by} ({m.license}
            {m.changed ? ', converted by HearthShelf' : ''})
          </span>
        ))}
        .
      </p>

      {removing && (
        <ConfirmDialog
          title={`Remove ${about.name}?`}
          message={about.removing}
          confirmLabel="Remove"
          danger
          onConfirm={() => {
            setRemoving(false)
            act.mutate('remove')
          }}
          onClose={() => setRemoving(false)}
        />
      )}
    </section>
  )
}
