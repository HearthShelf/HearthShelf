import { useCallback, useState } from 'react'

const KEY = 'hearthshelf:book-in-player'

/** Whether this phone shows the page in place of the cover while listening, for
 *  books that can follow the audio. Stays as it was left. */
export function useBookInPlayer(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) === '1')
  const set = useCallback((next: boolean) => {
    localStorage.setItem(KEY, next ? '1' : '0')
    setOn(next)
  }, [])
  return [on, set]
}
