import { create } from 'zustand'
import type { ABSChapter, ABSAudioTrack, ABSPlaybackSession } from '@/api/types'

interface PlayerState {
  sessionId: string | null
  libraryItemId: string | null
  // Set when a podcast episode is playing.
  episodeId: string | null
  // The book's library, from the play session (picks its starting speed).
  libraryId: string | null
  title: string | null
  author: string | null
  duration: number
  currentTime: number
  isPlaying: boolean
  chapters: ABSChapter[]
  tracks: ABSAudioTrack[]
  playbackSpeed: number
  volume: number
  // Bumped to ask the audio engine to seek to `seekTarget` (seconds).
  seekTarget: number
  seekNonce: number
  // Where playback was before the last big jump (a minute or more), offered
  // for a few seconds as "Undo jump". Cleared by UndoJumpToast.
  undoPosition: number | null
  // A panel the mini play bar / a note pop asked the full player to open on
  // arrival (chapters / bookmarks / queue / notes / a specific club).
  // Consumed and cleared by PlayerPage. `clubId` targets a specific club when
  // opening the club panel; `noteId` scrolls the notes pop to a note.
  requestedPanel: 'chapters' | 'bookmarks' | 'queue' | 'notes' | 'club' | null
  requestedClubId: string | null
  requestedNoteId: string | null
  // True when the most recent progress sync to ABS failed, so the player can
  // show a "Sync issue" pill instead of "Synced".
  syncError: boolean

  openSession: (session: ABSPlaybackSession, episodeId?: string) => void
  closeSession: () => void
  setCurrentTime: (time: number) => void
  setDuration: (duration: number) => void
  setPlaying: (playing: boolean) => void
  togglePlaying: () => void
  setSpeed: (speed: number) => void
  setVolume: (volume: number) => void
  seek: (time: number) => void
  undoJump: () => void
  dismissUndoJump: () => void
  requestPanel: (panel: 'chapters' | 'bookmarks' | 'queue') => void
  // Open the notes pop, optionally scrolled to a note.
  requestNotes: (noteId?: string) => void
  // Open a specific club's panel (from a note pop's deep-link).
  requestClub: (clubId: string) => void
  clearRequestedPanel: () => void
  setSyncError: (error: boolean) => void
}

// A seek at least this far from the playhead counts as a jump worth undoing.
const UNDO_JUMP_MIN_SEC = 60

const initialState = {
  sessionId: null,
  libraryItemId: null,
  episodeId: null,
  libraryId: null,
  title: null,
  author: null,
  duration: 0,
  currentTime: 0,
  isPlaying: false,
  chapters: [] as ABSChapter[],
  tracks: [] as ABSAudioTrack[],
  playbackSpeed: 1,
  volume: 1,
  seekTarget: 0,
  seekNonce: 0,
  undoPosition: null as number | null,
  requestedPanel: null as 'chapters' | 'bookmarks' | 'queue' | 'notes' | 'club' | null,
  requestedClubId: null as string | null,
  requestedNoteId: null as string | null,
  syncError: false,
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  ...initialState,

  openSession: (s, episodeId) =>
    set({
      sessionId: s.id,
      libraryItemId: s.libraryItemId,
      episodeId: episodeId ?? null,
      libraryId: s.libraryId ?? null,
      title: s.displayTitle,
      author: s.displayAuthor,
      duration: s.duration,
      currentTime: s.currentTime,
      chapters: s.chapters,
      tracks: s.audioTracks,
      isPlaying: true,
      seekTarget: s.currentTime,
      seekNonce: get().seekNonce + 1,
      undoPosition: null,
    }),

  closeSession: () =>
    set((state) => ({
      ...initialState,
      seekNonce: state.seekNonce,
      volume: state.volume,
      playbackSpeed: state.playbackSpeed,
    })),

  setCurrentTime: (currentTime) => set({ currentTime }),
  setDuration: (duration) => set({ duration }),
  setPlaying: (isPlaying) => set({ isPlaying }),
  togglePlaying: () => set((s) => ({ isPlaying: !s.isPlaying })),
  setSpeed: (playbackSpeed) => set({ playbackSpeed }),
  setVolume: (volume) => set({ volume: Math.max(0, Math.min(1, volume)) }),
  seek: (time) =>
    set((s) => ({
      seekTarget: time,
      seekNonce: s.seekNonce + 1,
      currentTime: time,
      undoPosition: Math.abs(time - s.currentTime) >= UNDO_JUMP_MIN_SEC ? s.currentTime : null,
    })),
  undoJump: () =>
    set((s) =>
      s.undoPosition === null
        ? {}
        : {
            seekTarget: s.undoPosition,
            seekNonce: s.seekNonce + 1,
            currentTime: s.undoPosition,
            undoPosition: null,
          },
    ),
  dismissUndoJump: () => set({ undoPosition: null }),
  requestPanel: (requestedPanel) => set({ requestedPanel }),
  requestNotes: (noteId) => set({ requestedPanel: 'notes', requestedNoteId: noteId ?? null }),
  requestClub: (clubId) => set({ requestedPanel: 'club', requestedClubId: clubId }),
  clearRequestedPanel: () =>
    set({ requestedPanel: null, requestedClubId: null, requestedNoteId: null }),
  setSyncError: (syncError) => set({ syncError }),
}))
