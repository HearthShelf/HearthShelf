/**
 * "Also reading this": shown on the player when other people on the server are
 * partway through the playing book and no club of yours is reading it. Opens a
 * small dialog to start a club with them or open their profile.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { HSClub, HSCoReader } from '@hearthshelf/core'
import { clubsKeys, createClub, inviteClubUsers } from '@/api/clubs'
import { Avatar } from '@/components/common/Avatar'
import { Icon } from '@/components/common/Icon'
import { Modal } from '@/components/common/Modal'
import { readerRatio } from '@/components/social/ReaderProgressMarkers'
import { PlayerPulseCard } from '@/components/player/PlayerPulseCard'

const CLUB_NAME_MAX = 120

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

export function PlayerCoReaders({
  readers,
  libraryItemId,
  bookTitle,
  onToast,
  onClubCreated,
}: {
  readers: HSCoReader[]
  libraryItemId: string
  bookTitle: string
  onToast: (message: string) => void
  /** Opens the new club (the player's club panel). */
  onClubCreated: (club: HSClub) => void
}) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const names = joinNames(readers.map((r) => r.username))
  const listening = readers.filter((r) => r.listeningNow)

  const start = useMutation({
    mutationFn: async () => {
      const club = await createClub(
        bookTitle.trim().slice(0, CLUB_NAME_MAX) || 'Reading together',
        libraryItemId,
        'closed',
      )
      const invited = await inviteClubUsers(
        club.id,
        readers.map((r) => r.userId),
      ).catch(() => 0)
      return { club, invited }
    },
    onSuccess: ({ club, invited }) => {
      setOpen(false)
      void qc.invalidateQueries({ queryKey: clubsKeys.forItem(libraryItemId) })
      onToast(
        invited > 0
          ? `Started ${club.name} and invited ${names}`
          : `Started ${club.name}. Invite people from the club.`,
      )
      onClubCreated(club)
    },
    onError: () => onToast('Could not start the club'),
  })

  return (
    <>
      <PlayerPulseCard
        icon="groups"
        kicker="Also reading this"
        title={
          listening.length > 0
            ? `${joinNames(listening.map((r) => r.username))} ${listening.length === 1 ? 'is' : 'are'} listening now`
            : `${names} ${readers.length === 1 ? 'is' : 'are'} partway through`
        }
        on={open}
        onClick={() => setOpen(true)}
        label={`${names} ${readers.length === 1 ? 'is' : 'are'} also reading this book. Start a book club with them or see their profile.`}
      />
      {open && (
        <Modal
          title="Also reading this"
          onClose={() => setOpen(false)}
          foot={
            <>
              <button className="btn" onClick={() => setOpen(false)}>
                Not now
              </button>
              <button
                className="btn btn-primary"
                disabled={start.isPending}
                onClick={() => start.mutate()}
              >
                <Icon name="groups" /> {start.isPending ? 'Starting…' : 'Start a book club'}
              </button>
            </>
          }
        >
          <p style={{ fontSize: 14, lineHeight: 1.5 }}>
            {names} {readers.length === 1 ? 'is' : 'are'} partway through this book too. Start a
            club for it and they get an invite.
          </p>
          <div className="co-readers-list">
            {readers.map((reader) => (
              <button
                key={reader.userId}
                className="co-reader-row"
                onClick={() => navigate(`/u/${encodeURIComponent(reader.userId)}`)}
                title={`View ${reader.username}'s profile`}
              >
                <Avatar userId={reader.userId} name={reader.username || 'Reader'} size={32} />
                <span className="co-reader-name">
                  <strong>{reader.username}</strong>
                  <small>
                    {Math.round(readerRatio(reader) * 100)}% through
                    {reader.listeningNow ? ' · listening now' : ''}
                  </small>
                </span>
                <span className="co-reader-link">
                  View profile <Icon name="chevron_right" />
                </span>
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  )
}
