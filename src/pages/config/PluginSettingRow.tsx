import type { ReactNode } from 'react'

interface PluginSettingRowProps {
  title: string
  desc: string
  /** Shown dimmed: another setting already decides this. */
  off?: boolean
  children?: ReactNode
}

/** One setting on a plugin's card, with its control on the right. */
export function PluginSettingRow({ title, desc, off, children }: PluginSettingRowProps) {
  return (
    <div
      className="set-row"
      // Wide controls move below the text where the card is narrow.
      style={{ flexWrap: 'wrap', ...(off && { opacity: 0.45, pointerEvents: 'none' }) }}
    >
      <div className="sr-meta" style={{ flex: '1 1 160px' }}>
        <div className="sr-t">{title}</div>
        <div className="sr-d">{desc}</div>
      </div>
      {children}
    </div>
  )
}
