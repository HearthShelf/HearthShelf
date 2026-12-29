import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { askForWrittenBook, getWrittenBook, writtenBookKey } from '@/api/plugins'
import { Icon } from '@/components/common/Icon'
import { pluginFailure } from '@/lib/pluginText'

interface MakeEbookButtonProps {
  itemId: string
  /** The ebook is in the library now: load the book again. */
  onReady: () => void
  onToast: (message: string) => void
}

/** For an admin, on an audiobook without an ebook: have Audio to text write one.
 *  Shows nothing until that plugin has been added. */
export function MakeEbookButton({ itemId, onReady, onToast }: MakeEbookButtonProps) {
  const qc = useQueryClient()
  const key = writtenBookKey(itemId)
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => getWrittenBook(itemId),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.status === 'asked' || q.state.data?.status === 'working' ? 5000 : false,
  })
  const ask = useMutation({
    mutationFn: () => askForWrittenBook(itemId),
    onSuccess: (next) => {
      qc.setQueryData(key, next)
      onToast('An ebook will be made from the audio')
    },
    onError: () => onToast('That did not work. Try again in a moment.'),
  })

  const status = data?.status
  useEffect(() => {
    if (status === 'ready') onReady()
    // Only when it becomes ready, not each time the page hands over a new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])

  if (!data?.enabled) return null
  const busy = status === 'asked' || status === 'working'
  let label = 'Make an ebook'
  if (status === 'asked') label = 'Ebook is waiting its turn'
  if (status === 'working')
    label = `Making an ebook${data.percent != null ? ` ${data.percent}%` : ''}`
  return (
    <button
      className="pill"
      disabled={busy || ask.isPending}
      title={
        status === 'failed'
          ? `Last time: ${pluginFailure(data.reason)}`
          : 'Write an ebook by listening to the audio'
      }
      onClick={() => ask.mutate()}
    >
      <Icon name="edit_note" /> {label}
    </button>
  )
}
