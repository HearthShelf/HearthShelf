import { useCallback, useEffect, useRef, useState } from 'react'
import type { Rendition } from 'epubjs'
import {
  createReadAlongEngine,
  type ReadAlongClock,
  type ReadAlongEngine,
  type ReadAlongTimings,
} from '@hearthshelf/core'

interface Options {
  /** The open book's rendition, or null while it loads. */
  rendition: Rendition | null
  timings: ReadAlongTimings | null | undefined
  /** Where the audio is, or null while this book is not the one playing. */
  clock: ReadAlongClock | null
  color: string
  /** A sentence was double-clicked: play from here. */
  onSeek: (positionSec: number) => void
}

/**
 * Binds the shared Read with audio page engine to an epub.js rendition: the spoken
 * sentence lights up, pages turn with the narration, and turning away by hand
 * stops the page moving until `follow` is called.
 */
export function useReadAlong({ rendition, timings, clock, color, onSeek }: Options) {
  const engineRef = useRef<ReadAlongEngine | null>(null)
  const [following, setFollowing] = useState(true)
  const latest = useRef({ onSeek, clock, color })
  latest.current = { onSeek, clock, color }

  useEffect(() => {
    if (!rendition || !timings) return
    const engine = createReadAlongEngine(rendition, {
      color: latest.current.color,
      onFollowChange: setFollowing,
      onSeek: (sec) => latest.current.onSeek(sec),
    })
    engine.setTimings(timings)
    engine.setClock(latest.current.clock)
    engineRef.current = engine
    setFollowing(true)
    return () => {
      engine.destroy()
      engineRef.current = null
    }
  }, [rendition, timings])

  const positionSec = clock?.positionSec
  const playing = clock?.playing ?? false
  const rate = clock?.rate ?? 1
  useEffect(() => {
    engineRef.current?.setClock(positionSec === undefined ? null : { positionSec, playing, rate })
  }, [positionSec, playing, rate])

  useEffect(() => engineRef.current?.setColor(color), [color])

  const follow = useCallback(() => engineRef.current?.setFollow(true), [])

  return { active: Boolean(rendition && timings && clock), following, follow }
}
