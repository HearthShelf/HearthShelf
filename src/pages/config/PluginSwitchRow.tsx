import { PluginSettingRow } from '@/pages/config/PluginSettingRow'

interface PluginSwitchRowProps {
  title: string
  desc: string
  on: boolean
  off?: boolean
  onChange: (on: boolean) => void
}

/** A setting that is on or off. */
export function PluginSwitchRow({ title, desc, on, off, onChange }: PluginSwitchRowProps) {
  return (
    <PluginSettingRow title={title} desc={desc} off={off}>
      <div
        className={'toggle' + (on ? ' on' : '')}
        role="switch"
        aria-label={title}
        aria-checked={on}
        aria-disabled={off}
        tabIndex={off ? -1 : 0}
        onClick={() => onChange(!on)}
        onKeyDown={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          onChange(!on)
        }}
      >
        <i />
      </div>
    </PluginSettingRow>
  )
}
