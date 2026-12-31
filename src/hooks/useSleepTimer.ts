import { useEffect } from 'react'
import { create } from 'zustand'
import { usePlayerStore } from '@/store/playerStore'
import { useSettingsStore } from '@/store/settingsStore'
import { getAudioElement } from '@/lib/audioRef'
import { inQuietHours } from '@/lib/quietHours'

export type SleepTab = 'duration' | 'chapter' | 'time'
type StopAt = 'start' | 'end'

export interface SleepCtl {
  tab: SleepTab
  setTab: (t: SleepTab) => void
  // active = a stop point is armed (duration countdown, chapter, or clock)
  active: boolean
  sleeping: boolean // a live countdown is running (duration/time)
  left: number // seconds remaining on a countdown
  endsAt: string // human label for the stop point
  curIdx: number
  bounds: { id: number; start: number; end: number; title: string }[]
  // chapter mode
  eoc: { idx: number; at: StopAt } | null
  setDuration: (mins: number) => void
  setChapter: (idx: number, at: StopAt) => void
  setClock: (hhmm: string) => void
  addTime: (mins: number) => void
  cancel: () => void
  // stop-behavior settings (mirrored to the settings store)
  // Graduated rewind amount in seconds (0 = resume exactly where it stopped).
  rewindSec: number
  setRewindSec: (v: number) => void
  maxRewind: number
  chapterBarrier: boolean
  setBarrier: (v: boolean) => void
  fade: boolean
  setFade: (v: boolean) => void
  fadeLen: number
  setFadeLen: (v: number) => void
}

function clockLabel(addSeconds: number): string {
  const d = new Date(Date.now() + addSeconds * 1000)
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

// One timer for the whole app: the player bar, the full player and the phone
// player all show and control the same one, and it outlives each of them.
interface SleepState {
  tab: SleepTab
  deadline: number | null // epoch ms
  left: number
  eoc: { idx: number; at: StopAt } | null
  // When the listener last turned a timer off, so quiet hours don't start
  // another one straight away.
  turnedOffAt: number
}
const useSleepStore = create<SleepState>(() => ({
  tab: 'duration',
  deadline: null,
  left: 0,
  eoc: null,
  turnedOffAt: 0,
}))

const startCountdown = (seconds: number) =>
  useSleepStore.setState({
    deadline: Date.now() + seconds * 1000,
    left: seconds,
    eoc: null,
    turnedOffAt: 0,
  })
const clearTimer = () => useSleepStore.setState({ deadline: null, left: 0, eoc: null })

const TURNED_OFF_MS = 12 * 60 * 60 * 1000

function maybeStartAuto() {
  const s = useSettingsStore.getState()
  const timer = useSleepStore.getState()
  if (!s.autoSleep || timer.deadline !== null || timer.eoc) return
  if (!inQuietHours(new Date(), s.autoSleepStart, s.autoSleepEnd)) {
    useSleepStore.setState({ turnedOffAt: 0 })
    return
  }
  if (Date.now() - timer.turnedOffAt < TURNED_OFF_MS) return
  startCountdown(s.autoSleepDur * 60)
}

let fade: number | undefined

// The stop sequence: fade, then rewind, then pause.
function fireStop() {
  clearTimer()
  // Already paused: rewinding now would only lose the listener's place.
  if (!usePlayerStore.getState().isPlaying) return
  const s = useSettingsStore.getState()
  const finish = () => {
    const { currentTime, chapters, volume, seek, setPlaying } = usePlayerStore.getState()
    if (s.sleepRewindSec > 0) {
      const back = Math.max(0, currentTime - s.sleepRewindSec)
      const cur = s.chapterBarrier ? chapters.find((c) => currentTime < c.end) : undefined
      seek(cur ? Math.max(cur.start, back) : back)
    }
    setPlaying(false)
    const el = getAudioElement()
    if (el) el.volume = volume
  }
  if (!s.sleepFade || !getAudioElement()) {
    finish()
    return
  }
  const steps = Math.max(1, s.sleepFadeLen)
  let elapsed = 0
  window.clearInterval(fade)
  fade = window.setInterval(() => {
    elapsed += 1
    const { isPlaying, volume } = usePlayerStore.getState()
    // Re-read the element on every step: a multi-track book can hand playback to
    // the next track's element while the fade is running.
    const el = getAudioElement()
    if (!isPlaying) {
      window.clearInterval(fade)
      if (el) el.volume = volume
      return
    }
    if (el) el.volume = Math.max(0, volume * (1 - elapsed / steps))
    if (elapsed >= steps) {
      window.clearInterval(fade)
      finish()
    }
  }, 1000)
}

/** Runs the timer. Mounted once, in AppShell. */
export function useSleepTimerEngine() {
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const running = useSleepStore((s) => s.deadline !== null)
  const eoc = useSleepStore((s) => s.eoc)

  useEffect(() => {
    if (isPlaying) maybeStartAuto()
  }, [isPlaying])

  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => {
      const { deadline } = useSleepStore.getState()
      if (deadline === null) return
      const left = Math.round((deadline - Date.now()) / 1000)
      if (left <= 0) fireStop()
      else useSleepStore.setState({ left })
    }, 1000)
    return () => window.clearInterval(id)
  }, [running])

  // Chapter mode: stop when playback crosses the target.
  useEffect(() => {
    if (!eoc) return
    return usePlayerStore.subscribe((p, prev) => {
      if (p.libraryItemId !== prev.libraryItemId) {
        // The target went with the old book. Stop if that book just played out,
        // rather than run on into the next one.
        const playedOut = prev.duration > 0 && prev.duration - prev.currentTime < 30
        if (playedOut && p.libraryItemId) fireStop()
        else clearTimer()
        return
      }
      const target = p.chapters[eoc.idx]
      if (target && p.currentTime >= (eoc.at === 'start' ? target.start : target.end)) fireStop()
    })
  }, [eoc])
}

/** The sleep timer as the player surfaces show and control it. */
export function useSleepTimer(): SleepCtl {
  const chapters = usePlayerStore((s) => s.chapters)
  const currentTime = usePlayerStore((s) => s.currentTime)
  const s = useSettingsStore()
  const set = s.set
  const { tab, left, eoc, deadline } = useSleepStore()

  const sleeping = deadline !== null
  let curIdx = chapters.findIndex((c) => currentTime < c.end)
  if (curIdx === -1) curIdx = Math.max(0, chapters.length - 1)

  return {
    tab,
    setTab: (next) => useSleepStore.setState({ tab: next }),
    active: sleeping || eoc !== null,
    sleeping,
    left,
    endsAt: sleeping ? clockLabel(left) : eoc ? `ch ${eoc.idx + 1} ${eoc.at}` : '',
    curIdx,
    bounds: chapters,
    eoc,
    setDuration: (mins) => startCountdown(mins * 60),
    setChapter: (idx, at) =>
      useSleepStore.setState({ deadline: null, left: 0, eoc: { idx, at }, turnedOffAt: 0 }),
    setClock: (hhmm) => {
      if (!hhmm) return
      const [h, m] = hhmm.split(':').map(Number)
      const target = new Date()
      target.setHours(h, m, 0, 0)
      if (target.getTime() <= Date.now()) target.setDate(target.getDate() + 1)
      startCountdown(Math.round((target.getTime() - Date.now()) / 1000))
    },
    addTime: (mins) => startCountdown(Math.max(0, left) + mins * 60),
    cancel: () => {
      clearTimer()
      useSleepStore.setState({ turnedOffAt: Date.now() })
    },
    rewindSec: s.sleepRewindSec,
    setRewindSec: (v) => set('sleepRewindSec', v),
    maxRewind: 300,
    chapterBarrier: s.chapterBarrier,
    setBarrier: (v) => set('chapterBarrier', v),
    fade: s.sleepFade,
    setFade: (v) => set('sleepFade', v),
    fadeLen: s.sleepFadeLen,
    setFadeLen: (v) => set('sleepFadeLen', v),
  }
}
