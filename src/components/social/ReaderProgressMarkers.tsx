import { joinNames, type HSReaderProgress } from '@hearthshelf/core'
import { Avatar } from '@/components/common/Avatar'
import { Icon } from '@/components/common/Icon'

export type ProgressReader = HSReaderProgress & { listeningNow?: boolean }

/** How far through the book a reader is, 0..1 (0 when unknown). */
export function readerRatio(reader: HSReaderProgress): number {
  if (reader.isFinished) return 1
  if (reader.currentTime == null || reader.duration == null || reader.duration <= 0) return 0
  return Math.max(0, Math.min(1, reader.currentTime / reader.duration))
}

/**
 * An avatar per reader laid along a progress bar: the one way the app shows
 * "who is where in this book". Used over the player's book bar, the car bar and
 * the Book Club race, for club members and co-readers alike. The parent sizes
 * and places the bar; this only lays out the avatars inside it.
 *
 * `live` pins one reader (normally you) to the local player's position, since
 * the server snapshot only refreshes periodically and would drift behind the
 * fill while you listen.
 *
 * Everyone who finished would sit on the same spot at the end, so one avatar
 * stands in for all of them and names them in its tooltip.
 */
export function ReaderProgressMarkers({
  readers,
  size = 18,
  live,
  className = 'club-progress-markers',
  label = 'Reader progress',
}: {
  readers: ProgressReader[]
  size?: number
  live?: { userId: string | undefined; ratio: number }
  className?: string
  label?: string
}) {
  if (readers.length === 0) return null
  const isLive = (reader: ProgressReader) => !!live?.userId && reader.userId === live.userId
  const done = readers.filter((reader) => reader.isFinished && !isLive(reader))
  const shown = readers.filter((reader) => !done.includes(reader) || reader === done[0])
  return (
    <div className={className} aria-label={label}>
      {shown.map((reader) => {
        const ratio = live && isLive(reader) ? live.ratio : readerRatio(reader)
        const finished = reader === done[0]
        return (
          <span
            key={reader.userId}
            className={finished ? 'finished' : reader.listeningNow ? 'listening' : ''}
            style={{ left: `${ratio * 100}%` }}
            title={
              finished
                ? `${joinNames(done.map((r) => r.username))} finished the book`
                : `${reader.username} · ${Math.round(ratio * 100)}%`
            }
          >
            <Avatar name={reader.username || 'Reader'} userId={reader.userId} size={size} />
            {finished && (
              <i className="reader-done">
                <Icon name="check" />
              </i>
            )}
          </span>
        )
      })}
    </div>
  )
}
