import { READ_ALONG_GOLD } from '@hearthshelf/core'
import type { ABSLibraryItem } from '@/api/types'
import { Icon } from '@/components/common/Icon'
import { useReadAlongBooks } from '@/hooks/useReadAlongBooks'

/** The book badge on a cover whose book has an ebook; gold when the page can
 *  follow the audio. For covers that are not a BookTile, which has its own. */
export function EbookMark({ item }: { item: ABSLibraryItem }) {
  const followsAudio = useReadAlongBooks().has(item.id)
  if (!item.media.ebookFormat) return null
  const label = followsAudio ? 'Has an ebook that follows the audio' : 'Has an ebook'
  return (
    <span
      className="cv-fmt"
      role="img"
      aria-label={label}
      title={label}
      style={followsAudio ? { color: READ_ALONG_GOLD } : undefined}
    >
      <Icon name={item.media.numAudioFiles === 0 ? 'menu_book' : 'auto_stories'} fill />
    </span>
  )
}
