// "Does the library already have this book?" for a followed book, by every
// signal we have - not just the ASIN.
//
// ASIN-only matching missed books whose library copy has no ASIN (common for
// files tagged by hand) or carries a different edition's ASIN. Those follows
// never flipped to arrived, and sat on Upcoming as "Date TBD" forever even
// though the book was on the shelf. Three signals, any one is enough:
//   1. the library holds the ASIN itself;
//   2. a series roster entry with that ASIN is owned (title / series-slot match,
//      the same matching the series page uses);
//   3. the library holds a book with the same normalized title and author.

import { getOwnedAsins, getOwnedBookIdentities, getOwnedBooksBySeries } from './absdb.js'
import { getRosterOwnedAsins } from './seriesRosterStore.js'
import {
  buildOwnedIndex,
  isOwnedExternalResult,
  ownedMatchKey,
} from '@hearthshelf/core/lib/ownedMatch'

function keepEarliest(map, key, ms) {
  if (!key || ms == null) return
  const cur = map.get(key)
  if (cur == null || ms < cur) map.set(key, ms)
}

export async function loadOwnedLookup() {
  const [asins, rosterAsins, identities] = await Promise.all([
    getOwnedAsins(),
    getOwnedBooksBySeries().then((bySeries) => getRosterOwnedAsins({ ownedBySeries: bySeries })),
    getOwnedBookIdentities(),
  ])
  const index = buildOwnedIndex(identities)
  // When the library first held each book, by ASIN and by title+author key.
  const addedByAsin = new Map()
  const addedByKey = new Map()
  for (const b of identities) {
    if (b.asin) keepEarliest(addedByAsin, b.asin.toLowerCase(), b.addedAt)
    keepEarliest(addedByKey, ownedMatchKey(b.title, b.author), b.addedAt)
  }
  return {
    /** True only for an ASIN the library itself carries. */
    hasAsin(asin) {
      return Boolean(asin) && asins.has(String(asin).toLowerCase())
    },
    /** True when any signal says the library has this book. */
    has({ asin, title, author }) {
      const a = asin ? String(asin).toLowerCase() : ''
      if (a && (asins.has(a) || rosterAsins.has(a))) return true
      return isOwnedExternalResult(index, { asin: null, title, author })
    },
    /**
     * When the library first held this book (ms), or null when the only match is
     * one with no date (a series-roster slot match). "Now in your library" alerts
     * use it to tell a book that just ARRIVED from one that was always there and
     * only started matching after a matching change.
     */
    addedAt({ asin, title, author }) {
      const dates = [
        asin ? addedByAsin.get(String(asin).toLowerCase()) : null,
        addedByKey.get(ownedMatchKey(title, author)),
      ].filter((d) => d != null)
      return dates.length ? Math.min(...dates) : null
    },
  }
}
