// The caller's finished books, from the same AudiobookShelf rows the Stats
// numbers count, joined to HearthShelf's own re-read counter.
//
// One source on purpose. The list used to come from book_completions alone (a
// nightly log) while the numbers came from ABS, so the two disagreed and
// correcting the list never moved the number.

import { normalizeAuthorCredit } from '@hearthshelf/core'
import { getBooksByMediaIdsBulk, getFinishedRowsForUser } from './absdb.js'
import { getAllCompletionsForUser } from './bookCompletionsStore.js'
import { getUncountedForUser } from './uncountedFinishes.js'

// "(Unabridged)" and punctuation differ between two copies of one book. A volume
// number does not come off: "Mage Tank 1" and "Mage Tank 2" are two books.
function titleKey(title) {
  return title
    .toLowerCase()
    .replace(/[([][^)\]]*[)\]]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

// Mark books that look counted twice: same title and author, unless their
// series numbers say they are different books. Rows in one set share a
// `duplicateGroup`.
export function markDuplicates(rows) {
  const byTitle = new Map()
  for (const row of rows) {
    row.duplicateGroup = null
    if (!row.counted) continue
    const title = titleKey(row.title)
    if (!title) continue
    const key = `${title}|${normalizeAuthorCredit(row.author)}`
    byTitle.set(key, [...(byTitle.get(key) ?? []), row])
  }
  for (const [key, group] of byTitle) {
    if (group.length < 2) continue
    const numbers = new Set(group.map((r) => r.sequence).filter(Boolean))
    const sets =
      numbers.size > 1 ? [...numbers].map((n) => group.filter((r) => r.sequence === n)) : [group]
    for (const set of sets) {
      if (set.length < 2) continue
      for (const row of set)
        row.duplicateGroup = numbers.size > 1 ? `${key}|${set[0].sequence}` : key
    }
  }
  return rows
}

/**
 * Every finish on record for one person. `counted` rows are exactly what the
 * Stats numbers count. The rest are finishes they set aside, plus books the log
 * remembers that ABS no longer marks finished (`stillFinished: false`), which is
 * what happens when a finished book is opened again.
 */
export async function getFinishedLog(userId) {
  const [finished, completions, uncounted] = await Promise.all([
    getFinishedRowsForUser(userId),
    getAllCompletionsForUser(userId),
    getUncountedForUser(userId),
  ])
  const rows = finished.map((f) => ({
    ...f,
    completions: Math.max(1, completions.get(f.mediaItemId)?.completions ?? 1),
    stillFinished: true,
    counted: !uncounted.has(f.mediaItemId),
  }))

  const current = new Set(finished.map((f) => f.mediaItemId))
  const lost = [...completions.keys()].filter((id) => !current.has(id))
  const books = await getBooksByMediaIdsBulk(lost)
  for (const mediaItemId of lost) {
    const book = books[mediaItemId]
    if (!book?.libraryItemId) continue
    const log = completions.get(mediaItemId)
    rows.push({
      mediaItemId,
      progressId: null,
      libraryItemId: book.libraryItemId,
      title: book.title || 'Untitled',
      author: book.author,
      durationSec: book.durationSec,
      sequence: null,
      lastFinishedAt: log.lastFinishedAt,
      year: null,
      completions: log.completions,
      stillFinished: false,
      counted: false,
    })
  }
  return markDuplicates(rows)
}

const text = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
const titleForSort = (r) => r.title.replace(/^(the|an?)\s+/i, '')

const SORTS = {
  finished: (a, b) => (a.lastFinishedAt ?? 0) - (b.lastFinishedAt ?? 0),
  title: (a, b) => text(titleForSort(a), titleForSort(b)),
  author: (a, b) => text(a.author, b.author),
  length: (a, b) => a.durationSec - b.durationSec,
}

/** Sort a copy of `rows`. Ties fall back to title then id, so paging is stable. */
export function sortFinished(rows, sort, dir) {
  const by = SORTS[sort] ?? SORTS.finished
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort(
    (a, b) => sign * by(a, b) || SORTS.title(a, b) || (a.mediaItemId < b.mediaItemId ? -1 : 1),
  )
}
