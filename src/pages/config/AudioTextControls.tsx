import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  audioTextDeviceText,
  audioTextTimeText,
  bookTotalsText,
  pluginActionErrorText,
  type HSAudioTextStatus,
  type HSPluginStatus,
} from '@hearthshelf/core'
import { convertAllBooks, pluginsKey } from '@/api/plugins'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { Icon } from '@/components/common/Icon'
import { usePluginSettings } from '@/hooks/usePluginSettings'
import { PluginBooksRows } from '@/pages/config/PluginBooksRows'
import { PluginChoiceRow } from '@/pages/config/PluginChoiceRow'
import { PluginHoursRows } from '@/pages/config/PluginHoursRows'
import { PluginSettingRow } from '@/pages/config/PluginSettingRow'
import { PluginSwitchRow } from '@/pages/config/PluginSwitchRow'

/** Which books Audio to text does, when, and how many at once. */
export function AudioTextControls({ status }: { status: HSAudioTextStatus }) {
  const qc = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const { settings, maxAtOnce, convertingAll, waiting, possible } = status
  const save = usePluginSettings('audio-text')
  const all = useMutation({
    mutationFn: (action: 'convert-all' | 'stop-all') => convertAllBooks(action),
    onSuccess: (next) =>
      qc.setQueryData<HSPluginStatus[]>(pluginsKey, (list) =>
        list?.map((p) => (p.id === next.id ? next : p)),
      ),
  })

  const failed = save.error ?? all.error
  const time = possible && audioTextTimeText(possible, status)

  return (
    <div style={{ marginTop: 'var(--s5)' }}>
      <div className="set-group">
        <PluginBooksRows
          settings={settings}
          everyTitle="Every audiobook"
          everyDesc="Work through all books that have no ebook, now and later."
          onChange={save.mutate}
        />
        {!settings.all && (possible?.books || convertingAll) && (
          <PluginSettingRow
            title={convertingAll ? 'Converting everything' : 'Convert all'}
            desc={
              convertingAll
                ? waiting
                  ? `${bookTotalsText(waiting)} left.`
                  : 'Counting what is left.'
                : `Do every book you have now, once: ${bookTotalsText(possible!)}.`
            }
          >
            <button
              className="btn btn-ghost"
              disabled={all.isPending}
              onClick={() => (convertingAll ? all.mutate('stop-all') : setConfirming(true))}
            >
              {convertingAll ? 'Stop' : 'Convert all'}
            </button>
          </PluginSettingRow>
        )}
        <PluginHoursRows
          hours={settings.hours}
          serverTime={status.serverTime}
          atEnd="Stops when the hours are over and goes on from there next time. Make an ebook does not wait."
          onChange={save.mutate}
        />
        {status.device && (
          <PluginChoiceRow
            title="Runs on"
            desc={audioTextDeviceText(status)}
            value={settings.device}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'cpu', label: 'Processor' },
              { value: 'gpu', label: 'Graphics card' },
            ]}
            onChange={(device) => save.mutate({ device })}
          />
        )}
        <PluginChoiceRow
          title="Books at the same time"
          desc={
            maxAtOnce > 1
              ? 'More gets through a library sooner, but keeps the server busier.'
              : status.device === 'gpu'
                ? 'The graphics card does one at a time.'
                : 'This server has room for one at a time.'
          }
          value={Math.min(settings.atOnce, maxAtOnce)}
          options={Array.from({ length: maxAtOnce }, (_, i) => ({
            value: i + 1,
            label: String(i + 1),
          }))}
          onChange={(atOnce) => save.mutate({ atOnce })}
        />
        <PluginSwitchRow
          title="Make way for the real ebook"
          desc="When you add the real EPUB to a book's folder, use that one and delete the one made here."
          on={settings.replace}
          onChange={(replace) => save.mutate({ replace })}
        />
      </div>

      {failed && (
        <div className="rr-err" style={{ marginTop: 'var(--s3)' }}>
          <Icon name="error" fill /> {pluginActionErrorText(failed.message)}
        </div>
      )}

      {confirming && possible && (
        <ConfirmDialog
          title="Convert all?"
          message={`${bookTotalsText(possible)}. ${
            time
              ? `On this server that takes ${time} with the settings here.`
              : 'That can take days or weeks. You will see how long once the first book is done.'
          } You can stop at any time.`}
          confirmLabel="Convert all"
          onConfirm={() => {
            setConfirming(false)
            all.mutate('convert-all')
          }}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  )
}
