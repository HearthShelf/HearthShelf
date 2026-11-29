import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getHsPermissions, hsDuplicateKeys, setHsPermission } from '@/api/duplicates'
import type { ABSAdminUser } from '@/api/types'
import { Icon } from '@/components/common/Icon'

// HearthShelf's own permissions for one user: narrow jobs HearthShelf does
// itself (with its service account), so an admin can hand them out without
// giving the book server's broad permissions. Each switch saves right away.
export function HearthShelfPermissions({ user }: { user: ABSAdminUser }) {
  const qc = useQueryClient()
  const { data, isError } = useQuery({
    queryKey: hsDuplicateKeys.permissions,
    queryFn: getHsPermissions,
    staleTime: 60 * 1000,
    retry: false,
  })
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const elevated = user.type === 'admin' || user.type === 'root'
  const catalog = Object.entries(data?.catalog ?? {})
  if (isError || !catalog.length) return null
  const granted = new Set(data?.grants?.[user.id] ?? [])

  const toggle = async (permission: string, on: boolean) => {
    setSaving(permission)
    setError(null)
    try {
      const res = await setHsPermission(user.id, permission, on)
      qc.setQueryData(hsDuplicateKeys.permissions, {
        ...data,
        grants: { ...(data?.grants ?? {}), [user.id]: res.permissions },
      })
    } catch {
      setError('Could not save that change. Try again in a moment.')
    } finally {
      setSaving(null)
    }
  }

  return (
    <>
      <div className="section-head">
        <Icon name="local_fire_department" />
        <h2>HearthShelf</h2>
      </div>
      <div className="cfg-card">
        {catalog.map(([key, info]) => {
          const on = elevated || granted.has(key)
          const locked = elevated || saving === key
          return (
            <div className="field-row" key={key}>
              <div className="fr-meta">
                <div className="fr-t">{info.label}</div>
                <div className="fr-d">
                  {info.description}
                  {elevated && ' Admins can always do this.'}
                </div>
              </div>
              <div
                className={'toggle' + (on ? ' on' : '')}
                role="switch"
                aria-checked={on}
                aria-disabled={locked}
                aria-label={info.label}
                style={locked ? { opacity: elevated ? 0.6 : 0.8, cursor: 'default' } : undefined}
                onClick={() => {
                  if (!locked) void toggle(key, !on)
                }}
              >
                <i />
              </div>
            </div>
          )
        })}
        {error && (
          <div className="be-warn">
            <Icon name="warning" /> {error}
          </div>
        )}
      </div>
    </>
  )
}
