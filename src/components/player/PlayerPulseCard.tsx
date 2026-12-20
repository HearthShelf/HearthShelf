import type { ReactNode } from 'react'
import { Icon } from '@/components/common/Icon'

/** The tappable social card under the player controls: who you're reading with
 *  and what to do about it. Book Club and "also reading this" both use it. */
export function PlayerPulseCard({
  icon,
  kicker,
  title,
  badge,
  on = false,
  onClick,
  label,
}: {
  icon: string
  kicker: string
  title: ReactNode
  badge?: number
  on?: boolean
  onClick: () => void
  label?: string
}) {
  return (
    <button className={'p-club-pulse' + (on ? ' on' : '')} onClick={onClick} aria-label={label}>
      <span className="p-club-pulse-icon">
        <Icon name={icon} />
      </span>
      <span>
        <small>{kicker}</small>
        <strong>{title}</strong>
      </span>
      {badge ? <b>{badge}</b> : null}
      <Icon name="chevron_right" />
    </button>
  )
}
