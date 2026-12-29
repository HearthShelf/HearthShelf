// Which books Audio to text should do, and in what order. No I/O.

import { withinHours } from '@hearthshelf/core'
import { understands } from './audioTextTool.js'
import { settingsOf } from './audioTextState.js'
import { isChosen } from './pluginState.js'
import { MAX_ATTEMPTS } from './pluginBooks.js'

const noEbookYet = (b) => !b.ebookFormat && !b.noEbooks

/** Books that can be done without anyone asking for them by name. */
export const canConvert = (b) =>
  noEbookYet(b) && !b.isFile && (!b.language || understands(b.language))

function untried(prev) {
  if (!prev) return true
  return prev.status === 'failed' && prev.retry === true && prev.attempts < MAX_ATTEMPTS
}

/**
 * Every book to do, in order: asked for by an admin (oldest first), being listened
 * to, then the rest, newest first. `recentIds` is who-is-listening order.
 */
export function pickBooks(audiobooks, state, recentIds) {
  const { books, data } = state
  const settings = settingsOf(state)
  const byId = new Map(audiobooks.map((b) => [b.id, b]))

  const asked = Object.keys(books)
    .filter((id) => books[id].status === 'asked' && byId.has(id) && noEbookYet(byId.get(id)))
    .sort((a, b) => books[a].askedAt - books[b].askedAt)
    .map((id) => ({ ...byId.get(id), asked: true }))

  const free = (b) => canConvert(b) && untried(books[b.id])
  const listening = settings.listening
    ? recentIds.map((id) => byId.get(id)).filter((b) => b && free(b))
    : []
  const rest = audiobooks
    .filter(
      (b) =>
        (isChosen(b, settings, data, new Set()) ||
          (data.convertAllAt && b.addedAt <= data.convertAllAt)) &&
        free(b),
    )
    .sort((a, b) => b.addedAt - a.addedAt)

  const seen = new Set()
  return [...asked, ...listening, ...rest].filter((b) => !seen.has(b.id) && seen.add(b.id))
}

/**
 * The books that should be worked on right now. Outside the set hours only those
 * asked for by name; and a book already under way keeps its place among the ones
 * nobody asked for.
 */
export function pickNow(queue, settings, { clock, activeIds, limit }) {
  const open = withinHours(settings.hours, clock)
  const rank = (b) => (b.asked ? 0 : activeIds.has(b.id) ? 1 : 2)
  return queue
    .filter((b) => b.asked || open)
    .map((b, i) => ({ b, i }))
    .sort((x, y) => rank(x.b) - rank(y.b) || x.i - y.i)
    .slice(0, limit)
    .map(({ b }) => b)
}
