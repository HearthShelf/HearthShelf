import { PluginSettingRow } from '@/pages/config/PluginSettingRow'

interface PluginChoiceRowProps<T> {
  title: string
  desc: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}

/** A setting with a few choices, one of which is picked. */
export function PluginChoiceRow<T extends string | number>({
  title,
  desc,
  value,
  options,
  onChange,
}: PluginChoiceRowProps<T>) {
  return (
    <PluginSettingRow title={title} desc={desc}>
      {options.length > 1 && (
        <div className="seg" role="group" aria-label={title}>
          {options.map((o) => (
            <button
              key={o.value}
              className={o.value === value ? 'on' : ''}
              aria-pressed={o.value === value}
              style={{ whiteSpace: 'nowrap' }}
              onClick={() => onChange(o.value)}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </PluginSettingRow>
  )
}
