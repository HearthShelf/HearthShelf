import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  PLUGIN_ABOUT,
  pluginActionErrorText,
  pluginBookText,
  pluginFailureText,
  pluginIdleText,
  pluginProgressText,
  pluginReadyText,
  pluginSizeText,
  type HSPluginAction,
  type HSPluginProgress,
  type HSPluginStatus,
} from '@hearthshelf/core'
import { pluginAction, pluginsKey } from '@/api/plugins'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Icon } from '@/components/common/Icon'
import { AudioTextControls } from '@/pages/config/AudioTextControls'
import { PluginHistory } from '@/pages/config/PluginHistory'
import { ReadAlongControls } from '@/pages/config/ReadAlongControls'

function Bar({ label, percent }: { label: string; percent: number }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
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
  )
}

function Working({ progress }: { progress: HSPluginProgress | null }) {
  const several = (progress?.books?.length ?? 0) > 1 ? progress!.books! : null
  if (several) {
    return (
      <div style={{ marginTop: 'var(--s4)' }}>
        {several.map((b) => (
          <div key={b.id} style={{ marginBottom: 'var(--s3)' }}>
            <div className="job-name">{b.title}</div>
            <div className="job-desc">{pluginBookText(b)}</div>
            {b.percent != null && <Bar label={b.title} percent={b.percent} />}
          </div>
        ))}
      </div>
    )
  }
  const percent = progress?.percent ?? null
  const { title, detail } = pluginProgressText(progress)
  return (
    <div style={{ marginTop: 'var(--s4)' }}>
      <div className="job-name">{title}</div>
      <div className="job-desc">{detail}</div>
      {percent != null && <Bar label={title} percent={percent} />}
    </div>
  )
}

/** One plugin: a button to add it, then how it is getting on. */
export function PluginCard({ plugin }: { plugin: HSPluginStatus }) {
  const qc = useQueryClient()
  const [removing, setRemoving] = useState(false)
  const about = PLUGIN_ABOUT[plugin.id]
  const details = plugin.audioText ?? plugin.readAlong
  const idle = !plugin.running && details ? pluginIdleText(details) : null
  const act = useMutation({
    mutationFn: (action: HSPluginAction) => pluginAction(plugin.id, action),
    onSuccess: (next) =>
      qc.setQueryData<HSPluginStatus[]>(pluginsKey, (all) =>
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
              Downloads about {pluginSizeText(plugin.downloadBytes)}. {about.adding}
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
          <Icon name="error" fill /> {pluginActionErrorText(act.error.message)}
        </div>
      )}

      {plugin.enabled && (
        <>
          {plugin.running && <Working progress={plugin.progress} />}
          {idle && (
            <div className="job-desc" style={{ marginTop: 'var(--s4)' }}>
              {idle}
            </div>
          )}
          {plugin.error && (
            <div className="rr-err" style={{ marginTop: 'var(--s4)' }}>
              <Icon name="error" fill /> {plugin.error}
            </div>
          )}
          <div style={{ marginTop: 'var(--s4)' }}>
            <div className="job-name">{pluginReadyText(plugin)}</div>
            <div className="job-desc">{about.readyNote}</div>
          </div>
          {plugin.readAlong && <ReadAlongControls status={plugin.readAlong} />}
          {plugin.audioText && <AudioTextControls status={plugin.audioText} />}
          {plugin.failed.length > 0 && (
            <div style={{ marginTop: 'var(--s4)' }}>
              <div className="job-name">Could not be done</div>
              {plugin.failed.map((b) => (
                <div key={b.id} className="job-desc" style={{ marginTop: 'var(--s2)' }}>
                  <Link to={`/book/${b.id}`} style={{ textDecoration: 'underline' }}>
                    {b.title || 'Untitled'}
                  </Link>
                  : {pluginFailureText(b.reason)}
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

      {(plugin.audioText || plugin.readAlong) && <PluginHistory id={plugin.id} />}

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
