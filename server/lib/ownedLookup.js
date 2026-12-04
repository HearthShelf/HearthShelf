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
import { buildOwnedIndex, isOwnedExternalResult } from '@hearthshelf/core/lib/ownedMatch'

export async function loadOwnedLookup() {
  const [asins, rosterAsins, identities] = await Promise.all([
    getOwnedAsins(),
    getOwnedBooksBySeries().then((bySeries) => getRosterOwnedAsins({ ownedBySeries: bySeries })),
    getOwnedBookIdentities(),
  ])
  const index = buildOwnedIndex(identities)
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
  }
}
