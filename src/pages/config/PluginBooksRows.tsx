import type { HSPluginChoices } from '@hearthshelf/core'
import { PluginSwitchRow } from '@/pages/config/PluginSwitchRow'

interface PluginBooksRowsProps {
  settings: HSPluginChoices
  everyTitle: string
  everyDesc: string
  onChange: (patch: Partial<HSPluginChoices>) => void
}

/** Which books a plugin works on by itself. */
export function PluginBooksRows({
  settings,
  everyTitle,
  everyDesc,
  onChange,
}: PluginBooksRowsProps) {
  return (
    <>
      <PluginSwitchRow
        title={everyTitle}
        desc={everyDesc}
        on={settings.all}
        onChange={(all) => onChange({ all })}
      />
      <PluginSwitchRow
        title="Books people listen to"
        desc="Books someone has listened to in the last month."
        on={settings.all || settings.listening}
        off={settings.all}
        onChange={(listening) => onChange({ listening })}
      />
      <PluginSwitchRow
        title="New books"
        desc="Books added to the library from now on."
        on={settings.all || settings.future}
        off={settings.all}
        onChange={(future) => onChange({ future })}
      />
    </>
  )
}
