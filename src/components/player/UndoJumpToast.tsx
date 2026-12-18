import { useEffect } from 'react'
import { formatTimestamp } from '@hearthshelf/core'
import { usePlayerStore } from '@/store/playerStore'
import { Icon } from '@/components/common/Icon'

// How long "Undo jump" stays up after a big seek.
const UNDO_JUMP_MS = 8000

// Offers one tap back after a seek, chapter jump or scrubber click that moved
// the book a minute or more, so a mis-click is easy to take back.
export function UndoJumpToast() {
  const undoPosition = usePlayerStore((s) => s.undoPosition)
  const undoJump = usePlayerStore((s) => s.undoJump)
  const dismiss = usePlayerStore((s) => s.dismissUndoJump)

  useEffect(() => {
    if (undoPosition === null) return
    const id = window.setTimeout(dismiss, UNDO_JUMP_MS)
    return () => window.clearTimeout(id)
  }, [undoPosition, dismiss])

  if (undoPosition === null) return null
  return (
    <div className="p-toast" style={{ bottom: 128 }} role="status">
      <Icon name="undo" /> Jumped from {formatTimestamp(undoPosition)}
      <button
        type="button"
        onClick={undoJump}
        style={{ fontWeight: 700, color: 'var(--accent)', marginLeft: 4 }}
      >
        Undo
      </button>
    </div>
  )
}
