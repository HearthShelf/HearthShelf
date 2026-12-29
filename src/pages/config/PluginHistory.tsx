import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { pluginEventText, type HSPluginId } from '@hearthshelf/core'
import { getPluginHistory, pluginHistoryKey } from '@/api/plugins'
import { Icon } from '@/components/common/Icon'

const FEW = 10

const when = (at: number | null) =>
  at === null
    ? 'Earlier'
    : new Date(at).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })

/** What a plugin did and when, newest first. Closed until asked for. */
export function PluginHistory({ id }: { id: HSPluginId }) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState(false)
  const { data, isError } = useQuery({
    queryKey: pluginHistoryKey(id),
    queryFn: () => getPluginHistory(id),
    enabled: open,
    refetchInterval: 30_000,
  })

  return (
    <div style={{ marginTop: 'var(--s4)' }}>
      <button className="btn btn-ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'expand_less' : 'expand_more'} /> History
      </button>
      {open && (
        <div style={{ marginTop: 'var(--s3)' }}>
          {isError && <div className="job-desc">Could not load the history. Try again later.</div>}
          {data?.length === 0 && <div className="job-desc">Nothing yet.</div>}
          {data?.slice(0, all ? undefined : FEW).map((e, i) => (
            <div key={`${e.id}-${e.at ?? i}`} style={{ marginBottom: 'var(--s3)' }}>
              <div style={{ display: 'flex', gap: 'var(--s3)', alignItems: 'baseline' }}>
                <Link to={`/book/${e.id}`} className="job-name" style={{ flex: 1, minWidth: 0 }}>
                  {e.title || 'Untitled'}
                </Link>
                <span className="job-desc" style={{ whiteSpace: 'nowrap' }}>
                  {when(e.at)}
                </span>
              </div>
              <div className="job-desc">{pluginEventText(id, e)}.</div>
            </div>
          ))}
          {!all && (data?.length ?? 0) > FEW && (
            <button className="btn btn-ghost" onClick={() => setAll(true)}>
              Show all {data!.length}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
