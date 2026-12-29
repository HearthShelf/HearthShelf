import type { HSPluginChoices } from '@hearthshelf/core'
import { PluginSettingRow } from '@/pages/config/PluginSettingRow'
import { PluginSwitchRow } from '@/pages/config/PluginSwitchRow'

const DEFAULT_HOURS = { from: '01:00', to: '07:00' }

interface PluginHoursRowsProps {
  hours: HSPluginChoices['hours']
  serverTime: string
  /** What happens to a book that is under way when the hours are over. */
  atEnd: string
  onChange: (patch: Pick<HSPluginChoices, 'hours'>) => void
}

/** When a plugin may work. */
export function PluginHoursRows({ hours, serverTime, atEnd, onChange }: PluginHoursRowsProps) {
  const time = (which: 'from' | 'to', label: string) => (
    <input
      className="fld"
      type="time"
      aria-label={label}
      value={hours![which]}
      onChange={(e) =>
        e.target.value && onChange({ hours: { ...hours!, [which]: e.target.value } })
      }
    />
  )
  return (
    <>
      <PluginSwitchRow
        title="Only at set hours"
        desc={
          hours ? `${atEnd} It is ${serverTime} on the server.` : 'Off: works at any time of day.'
        }
        on={!!hours}
        onChange={(on) => onChange({ hours: on ? DEFAULT_HOURS : null })}
      />
      {hours && (
        <PluginSettingRow title="Hours" desc="Can run past midnight.">
          <div className="time-row">
            {time('from', 'Start at')}
            <span style={{ color: 'var(--text-muted)' }}>to</span>
            {time('to', 'Stop at')}
          </div>
        </PluginSettingRow>
      )}
    </>
  )
}
