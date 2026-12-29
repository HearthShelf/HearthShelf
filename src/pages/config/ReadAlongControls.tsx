import { pluginActionErrorText, type HSReadAlongStatus } from '@hearthshelf/core'
import { Icon } from '@/components/common/Icon'
import { usePluginSettings } from '@/hooks/usePluginSettings'
import { PluginBooksRows } from '@/pages/config/PluginBooksRows'
import { PluginChoiceRow } from '@/pages/config/PluginChoiceRow'
import { PluginHoursRows } from '@/pages/config/PluginHoursRows'

/** Which books Read with audio does, when, and how hard it works. */
export function ReadAlongControls({ status }: { status: HSReadAlongStatus }) {
  const { settings } = status
  const save = usePluginSettings('read-along')
  return (
    <div style={{ marginTop: 'var(--s5)' }}>
      <div className="set-group">
        <PluginBooksRows
          settings={settings}
          everyTitle="Every book"
          everyDesc="All books that have both an EPUB and an audiobook, now and later."
          onChange={save.mutate}
        />
        <PluginHoursRows
          hours={settings.hours}
          serverTime={status.serverTime}
          atEnd="The book it is on is finished first, which takes minutes."
          onChange={save.mutate}
        />
        <PluginChoiceRow
          title="Processor use"
          desc="Other things on the server always go first. Using less also means less heat and noise."
          value={settings.processor}
          options={[
            { value: 'quarter', label: 'Quarter' },
            { value: 'half', label: 'Half' },
            { value: 'all', label: 'All' },
          ]}
          onChange={(processor) => save.mutate({ processor })}
        />
      </div>
      {save.error && (
        <div className="rr-err" style={{ marginTop: 'var(--s3)' }}>
          <Icon name="error" fill /> {pluginActionErrorText(save.error.message)}
        </div>
      )}
    </div>
  )
}
