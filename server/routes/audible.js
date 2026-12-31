// HearthShelf's own Audible catalog search. Mounted at /hs/audible/search.
// HearthShelf owns discovery; this works regardless of whether RMAB is
// connected (RMAB is only the request/download executor). Calls Audible's
// public catalog API directly - no auth, no third-party dependency.
//
// Verified against the Audible catalog API shape: GET {apiBase}/1.0/catalog/
// products?keywords=&num_results=&page=&response_groups=... returns
// { products: [...], total_results }. We map each product to the same result
// shape the request UI already consumes (mirrors RMAB's search result).
//
// The catalog region (us|ca|uk|au|in|de|es|fr) lives in the integrations_config
// table, editable from Config > Integrations and seeded from AUDIBLE_REGION on
// first boot. See server/integrations.js.

import { json } from '../lib/http.js'
import { getIntegrations } from '../integrations.js'
import {
  getSeriesRoster,
  getSeriesRosterSummaries,
  getSeriesRosterById,
  getSeriesRosterByAsin,
  saveSeriesRoster,
} from '../lib/seriesRosterStore.js'
import { getLibraryItemByAsin, getOwnedBooksBySeries, getOwnedSeriesBooks } from '../lib/absdb.js'
import { getDismissals } from '../dismissals.js'
import { stampOwned } from '../lib/seriesOwned.js'

const PAGE_SIZE = 25
const RESPONSE_GROUPS =
  'contributors,product_desc,product_attrs,product_extended_attrs,media,rating,series,category_ladders,product_details'

// Region -> Audible catalog API host. Mirrors the public marketplaces.
const REGION_API = {
  us: 'https://api.audible.com',
  ca: 'https://api.audible.ca',
  uk: 'https://api.audible.co.uk',
  au: 'https://api.audible.com.au',
  in: 'https://api.audible.in',
  de: 'https://api.audible.de',
  es: 'https://api.audible.es',
  fr: 'https://api.audible.fr',
}

function apiBase(region) {
  return REGION_API[region] || REGION_API.us
}

// Resolve the configured Audible region from the integrations config.
export async function currentRegion() {
  const { audibleRegion } = await getIntegrations()
  return audibleRegion || 'us'
}

// Map a raw Audible catalog product to our search-result shape.
function mapProduct(product) {
  const author = (product.authors ?? []).map((a) => a.name).join(', ')
  const authorAsin = product.authors?.[0]?.asin ?? undefined
  const narrator =
    product.narrators && product.narrators.length > 0
      ? product.narrators.map((n) => n.name).join(', ')
      : undefined
  const description = product.publisher_summary ?? product.merchandising_summary ?? undefined
  const coverArtUrl = product.product_images?.['500'] ?? undefined

  let series
  let seriesAsin
  if (Array.isArray(product.series) && product.series.length > 0) {
    const preferred =
      product.series.find((s) => s.sequence && String(s.sequence).trim() !== '') ??
      product.series[0]
    series = preferred.title ?? undefined
    seriesAsin = preferred.asin ?? undefined
  }

  // Precise publication instant (better for day-accurate countdowns than the
  // date-only release_date); `upcoming` is a future release relative to now.
  //
  // Audible's 2200-01-01 means "announced, not scheduled". That IS upcoming,
  // but the date itself is unusable - clients treat it as no date at all and
  // show "Date TBD" rather than counting down ~63000 days.
  const publicationDatetime = product.publication_datetime ?? undefined
  const releaseDate = product.release_date ?? undefined
  const unscheduled = String(publicationDatetime || releaseDate || '').startsWith('2200')
  const relMs = Date.parse(publicationDatetime || releaseDate || '')
  const upcoming = unscheduled ? true : Number.isNaN(relMs) ? undefined : relMs > Date.now()

  return {
    asin: product.asin,
    title: product.title ?? '',
    author,
    authorAsin,
    narrator,
    // Lowercase language name ("english", "german"): a series' translations are
    // children of the same series, and clients drop the ones not in the
    // series' language (@hearthshelf/core realRosterBooks).
    language: product.language ? String(product.language).toLowerCase() : undefined,
    description,
    coverArtUrl,
    durationMinutes: product.runtime_length_min ?? undefined,
    releaseDate,
    publicationDatetime,
    upcoming,
    rating: product.rating?.overall_distribution?.display_stars ?? undefined,
    series,
    seriesAsin,
  }
}

// Short in-memory TTL cache, keyed by region+query+page, to cut repeat Audible
// calls and smooth rate limits. Bounded so it can't grow unbounded.
const TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 200
const cache = new Map() // key -> { at, value }

function cacheGet(key) {
  const hit = cache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(key)
    return null
  }
  return hit.value
}

function cacheSet(key, value) {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, { at: Date.now(), value })
}

// `strict` throws when Audible could not be asked, for callers that must tell
// "no match" from "no answer".
async function searchAudible(query, page, region, { strict = false } = {}) {
  const base = apiBase(region)
  const params = new URLSearchParams({
    keywords: query,
    num_results: String(PAGE_SIZE),
    page: String(Math.max(0, page - 1)),
    response_groups: RESPONSE_GROUPS,
  })
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 15000)
  try {
    const res = await fetch(`${base}/1.0/catalog/products?${params.toString()}`, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`Audible answered ${res.status}`)
    const data = await res.json()
    const products = data?.products ?? []
    const totalResults = data?.total_results ?? 0
    const results = products.map(mapProduct)
    return {
      results,
      totalResults,
      page,
      hasMore:
        results.length > 0 &&
        (totalResults > 0 ? totalResults > page * PAGE_SIZE : results.length >= PAGE_SIZE),
    }
  } catch (err) {
    if (strict) throw err
    return { results: [], totalResults: 0, page, hasMore: false }
  } finally {
    clearTimeout(t)
  }
}

// Normalize an author name for comparison: lowercase, drop punctuation and
// middle initials' periods, collapse whitespace.
function normalizeAuthor(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Do two author strings refer to the same person? Audible may list "Andrew
// Karevik, LitRPG Freaks" where ABS has just "Andrew Karevik", so compare the
// comma-separated names and accept any overlap.
function authorsOverlap(a, b) {
  const split = (s) =>
    String(s ?? '')
      .split(',')
      .map(normalizeAuthor)
      .filter(Boolean)
  const setA = new Set(split(a))
  if (!setA.size) return false
  return split(b).some((n) => setA.has(n))
}

// Resolve a series name to its Audible series ASIN. ABS exposes no series ASIN,
// so a name search is the only bridge - but a name ALONE is ambiguous: distinct
// series share titles (Karevik's "Accidental Champion" vs Herzman's), and
// picking by raw popularity attached the wrong roster to a series, listing
// another author's books as "missing from your library".
//
// So candidates whose books share an author with the library's own copies win
// over more-popular but unrelated ones. `ownedAuthors` are the author strings of
// the books ABS already holds in this series; with none (or no author match at
// all) this degrades to the old popularity vote rather than returning nothing,
// keeping single-series libraries working exactly as before.
export async function resolveSeriesAsin(name, region, ownedAuthors = [], { strict = false } = {}) {
  const norm = name.trim().toLowerCase()
  const { results } = await searchAudible(name, 1, region, { strict })
  const tally = new Map() // seriesAsin -> { title, asin, count, authorHits }
  for (const r of results) {
    if (!r.seriesAsin || !r.series) continue
    if (r.series.trim().toLowerCase() !== norm) continue
    const cur = tally.get(r.seriesAsin) ?? {
      title: r.series,
      asin: r.seriesAsin,
      count: 0,
      authorHits: 0,
    }
    cur.count++
    if (ownedAuthors.some((owned) => authorsOverlap(owned, r.author))) cur.authorHits++
    tally.set(r.seriesAsin, cur)
  }
  // Author agreement first, popularity only as the tiebreak.
  let best = null
  for (const v of tally.values()) {
    if (!best) {
      best = v
      continue
    }
    if (v.authorHits !== best.authorHits) {
      if (v.authorHits > best.authorHits) best = v
      continue
    }
    if (v.count > best.count) best = v
  }
  return best // { title, asin, count, authorHits } | null
}

// An "announcement placeholder": Audible's stub for a book that exists but has
// no schedule yet. Sentinel release date 2200-01-01, no narrator, no runtime -
// none of it known when the book was announced. A real dated book, even a year
// out, has all three.
function isPlaceholderBook(book) {
  const rel = book.releaseDate ?? book.publicationDatetime ?? ''
  if (!String(rel).startsWith('2200')) return false
  return !book.narrator && !book.durationMinutes
}

function seqKeyOf(sequence) {
  if (sequence == null) return ''
  const n = parseFloat(String(sequence).replace(/[^\d.]/g, ''))
  return Number.isFinite(n) ? String(n) : ''
}

// Audible lists some series books TWICE: the real product, plus the placeholder
// left over from when it was announced. Both are children of the series and
// share a sequence, so the series reads as having duplicates - one proper row,
// one coverless row with a mangled author ("Zogarth .").
//
// A SEQUENCED placeholder is dropped only when a real product occupies its
// sequence; standing alone it is the only record of a genuinely upcoming book.
// An UNSEQUENCED placeholder is always dropped - Audible carries a tail of
// announced-only stubs with no position in the series, and each one counts as a
// book the user is "missing" forever.
//
// Mirror of @hearthshelf/core isPhantomRosterBook (the server runs plain .js and
// can't import the .ts). Keep in step with src/lib/series.ts.
function isPhantomRosterBook(book, books) {
  if (!isPlaceholderBook(book)) return false
  const slot = seqKeyOf(book.sequence)
  if (!slot) return true
  return books.some((b) => b !== book && seqKeyOf(b.sequence) === slot && !isPlaceholderBook(b))
}

// Fetch the child books of a series by its ASIN, ordered by series sequence.
// `strict` as in searchAudible.
export async function fetchSeriesBooks(seriesAsin, region, { strict = false } = {}) {
  const base = apiBase(region)
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 15000)
  try {
    // 1) the series product -> child relationships (asin + sequence).
    const relRes = await fetch(
      `${base}/1.0/catalog/products/${encodeURIComponent(seriesAsin)}?response_groups=relationships`,
      { signal: ctrl.signal, headers: { Accept: 'application/json' } },
    )
    if (!relRes.ok) throw new Error(`Audible answered ${relRes.status}`)
    const relData = await relRes.json()
    const rels = (relData?.product?.relationships ?? []).filter(
      (r) => r.relationship_to_product === 'child' && r.asin,
    )
    if (!rels.length) return []
    const seqByAsin = new Map(rels.map((r) => [r.asin, r.sequence ?? null]))
    const asins = rels.map((r) => r.asin).slice(0, 50)

    // 2) batch-fetch the child products for display details.
    const params = new URLSearchParams({ asins: asins.join(','), response_groups: RESPONSE_GROUPS })
    const prodRes = await fetch(`${base}/1.0/catalog/products?${params.toString()}`, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    })
    if (!prodRes.ok) throw new Error(`Audible answered ${prodRes.status}`)
    const prodData = await prodRes.json()
    const products = prodData?.products ?? []
    const all = products.map((p) => ({
      ...mapProduct(p),
      sequence: seqByAsin.get(p.asin) ?? null,
    }))
    // Filtered against the WHOLE roster: the predicate needs to know whether a
    // placeholder is superseded by a real product at the same sequence.
    const mapped = all.filter((b) => !isPhantomRosterBook(b, all))
    // Order by numeric sequence when available.
    mapped.sort((a, b) => (parseFloat(a.sequence) || 0) - (parseFloat(b.sequence) || 0))
    return mapped
  } catch (err) {
    if (strict) throw err
    return []
  } finally {
    clearTimeout(t)
  }
}

// Fetch a single Audible product by ASIN, mapped to our result shape. null when
// not found. Used by the upcoming-book page (reachable fresh, e.g. from a push
// deep-link, without the series roster in hand).
export async function fetchProduct(asin, region) {
  const base = apiBase(region)
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 15000)
  try {
    const params = new URLSearchParams({ response_groups: RESPONSE_GROUPS })
    const r = await fetch(
      `${base}/1.0/catalog/products/${encodeURIComponent(asin)}?${params.toString()}`,
      { signal: ctrl.signal, headers: { Accept: 'application/json' } },
    )
    if (!r.ok) return null
    const data = await r.json()
    return data?.product ? mapProduct(data.product) : null
  } catch {
    return null
  } finally {
    clearTimeout(t)
  }
}

// Re-stamp a roster's `owned` flags from the library as it is RIGHT NOW.
//
// The two halves of a roster age at completely different rates: the Audible book
// list changes when the author publishes, while "do I own this" changes the
// moment a book lands in ABS. Both used to be frozen together - the precomputed
// roster is only refreshed by the nightly series-roster job, and the live-resolve
// path cached for 10 minutes - so a book added today kept its stale `owned:false`
// and the series page listed it twice: once in reading order, once under "not in
// your library". Ownership is one indexed read of ABS's own db, so resolve it per
// request and leave only the expensive Audible half cached.
//
// Returns `books` unchanged when ownership can't be resolved (no series id - an
// older client sending only ?q=; ABS's db not mounted; a series with no owned
// books), so a slim deploy behaves exactly as before and clients fall back to
// their own title/sequence matching.
async function withFreshOwned(seriesId, books, seriesName) {
  if (!seriesId || !books.length) return books
  try {
    const owned = await getOwnedSeriesBooks(seriesId)
    if (!owned.length) return books
    return stampOwned(books, owned, seriesName)
  } catch {
    return books
  }
}

// Same, for a stored roster: the refreshed flags are written back when they
// actually changed, so the other readers of series_roster (the release-notify
// job) see the new state too instead of waiting for the next sweep.
async function refreshStoredRoster(roster) {
  const books = await withFreshOwned(roster.seriesId, roster.books, roster.name)
  if (books === roster.books) return roster.books
  const changed = books.some((b, i) => b.owned !== roster.books[i]?.owned)
  if (changed) {
    try {
      await saveSeriesRoster({
        seriesId: roster.seriesId,
        name: roster.name,
        seriesAsin: roster.seriesAsin,
        seriesTitle: roster.seriesTitle,
        books,
      })
    } catch {
      // Serving the fresh flags matters more than persisting them; the nightly
      // sweep will write them anyway.
    }
  }
  return books
}

export async function handleAudible(req, res, url, ctx) {
  const p = url.pathname
  if (!p.startsWith('/hs/audible/')) return false
  if (req.method !== 'GET') return (json(res, 405, { error: 'method_not_allowed' }), true)
  if (!ctx) return (json(res, 401, { error: 'unauthorized' }), true)

  const region = await currentRegion()

  // Resolve a durable /upcoming/:asin link to the library detail route after
  // the book has landed in ABS. This uses ABS's local database, so it is an
  // exact ASIN match and does not depend on a catalog search or a stale roster.
  // Everything below this point calls Audible's public catalog API. When the
  // admin has turned Audible off (Config > Integrations), answer as though the
  // catalog simply has nothing rather than making the call - clients already
  // treat an empty roster as "no upcoming/missing data" and degrade to
  // owned-only views, so this needs no client cooperation to be safe.
  //
  // Deliberately placed AFTER /library-item: that branch resolves an ASIN
  // against ABS's OWN database, so links already handed out keep working with
  // the catalog disabled.
  const audibleOff = async () => !(await getIntegrations()).audibleEnabled

  if (p === '/hs/audible/library-item') {
    const asin = (url.searchParams.get('asin') ?? '').trim()
    if (!asin) return (json(res, 400, { error: 'asin_required' }), true)
    const item = await getLibraryItemByAsin(asin)
    return (json(res, 200, { libraryItemId: item?.libraryItemId ?? null }), true)
  }

  // Catalog search: GET /hs/audible/search?q=
  if (p === '/hs/audible/search') {
    const q = (url.searchParams.get('q') ?? url.searchParams.get('query') ?? '').trim()
    const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1)
    if (await audibleOff()) {
      return (
        json(res, 200, { query: q, results: [], totalResults: 0, page, hasMore: false }),
        true
      )
    }
    if (q.length < 2) {
      return (
        json(res, 200, { query: q, results: [], totalResults: 0, page, hasMore: false }),
        true
      )
    }
    const key = `${region}|${q.toLowerCase()}|${page}`
    const cached = cacheGet(key)
    if (cached) return (json(res, 200, { query: q, ...cached }), true)
    const result = await searchAudible(q, page, region)
    cacheSet(key, result)
    return (json(res, 200, { query: q, ...result }), true)
  }

  // Single product by ASIN: GET /hs/audible/product?asin=<asin>
  if (p === '/hs/audible/product') {
    const asin = (url.searchParams.get('asin') ?? '').trim()
    if (!asin) return (json(res, 400, { error: 'asin_required' }), true)
    // 404 rather than an empty body: callers already handle "no such product",
    // and a fabricated empty product would render as a blank book page.
    if (await audibleOff()) return (json(res, 404, { error: 'not_found' }), true)
    const key = `product|${region}|${asin}`
    const cached = cacheGet(key)
    if (cached) return (json(res, 200, cached), true)
    const product = await fetchProduct(asin, region)
    if (!product) return (json(res, 404, { error: 'not_found' }), true)
    cacheSet(key, product)
    return (json(res, 200, product), true)
  }

  // Series books: GET /hs/audible/series?q=<series name>&seriesId=<abs series id>
  // Prefers the precomputed roster (the nightly series-roster job) - it carries a
  // library-wide `owned` flag per book and needs no live Audible call. Falls back
  // to resolving live for a series the job hasn't swept yet (new series, or job
  // never run), so a cold instance still works while the sweep catches up.
  //
  // Either way the `owned` flags are re-stamped from ABS's db before responding
  // (withFreshOwned): the book list can be a day old harmlessly, but ownership
  // can't - a stale flag puts a book the user just added under "not in your
  // library" on the same page that lists it as owned.
  //
  // seriesId is what actually identifies the series; a name alone is ambiguous
  // (two series can share one). It's optional for back-compat with older clients,
  // which get the name lookup - and that returns nothing when the name is
  // ambiguous rather than guessing the wrong series.
  // Owned/total counts for EVERY swept series, for the library's series grid.
  // One request instead of one per card, and counts only - the full rosters
  // would be megabytes to render a badge. Placed before /hs/audible/series so
  // the more specific path wins.
  //
  // Served from stored rosters alone: a series the nightly sweep hasn't reached
  // is absent, and the grid falls back to showing it exactly as before. A
  // library page must never fan out into hundreds of live Audible resolves.
  if (p === '/hs/audible/series-summary') {
    if (await audibleOff()) return (json(res, 200, { series: [] }), true)
    try {
      const [dismissals, ownedBySeries] = await Promise.all([
        getDismissals(ctx.serverId, ctx.userId).catch(() => null),
        getOwnedBooksBySeries(),
      ])
      const series = await getSeriesRosterSummaries({
        ignoredAsins: dismissals?.rosterAsins ?? [],
        ownedBySeries,
      })
      return (json(res, 200, { series }), true)
    } catch {
      // Counts are decoration on the grid; failing the whole page over them
      // would be worse than showing it without the badges.
      return (json(res, 200, { series: [] }), true)
    }
  }

  if (p === '/hs/audible/series') {
    const name = (url.searchParams.get('q') ?? '').trim()
    // Empty roster = "no catalog data for this series", which every client
    // already treats as owned-only (no missing books, no countdowns).
    if (await audibleOff()) {
      return (json(res, 200, { name, seriesAsin: null, books: [] }), true)
    }
    const seriesId = (url.searchParams.get('seriesId') ?? '').trim()
    // A caller holding only the Audible series ASIN (a series subscription -
    // the follow stores the ASIN, not an ABS series id) can ask by it directly.
    // Precise, and it needs no live Audible call when the sweep has run.
    const bySeriesAsin = (url.searchParams.get('seriesAsin') ?? '').trim()
    if (bySeriesAsin) {
      const roster = await getSeriesRosterByAsin(bySeriesAsin)
      if (!roster) {
        return (json(res, 200, { name, seriesAsin: null, books: [] }), true)
      }
      return (
        json(res, 200, {
          name: roster.name,
          seriesAsin: roster.seriesAsin,
          seriesTitle: roster.seriesTitle,
          books: await refreshStoredRoster(roster),
        }),
        true
      )
    }
    if (name.length < 2 && !seriesId) {
      return (json(res, 200, { name, seriesAsin: null, books: [] }), true)
    }

    // 1) Precomputed (owned-flagged) roster, by id when we have one.
    const precomputed = seriesId ? await getSeriesRosterById(seriesId) : await getSeriesRoster(name)
    if (precomputed) {
      return (
        json(res, 200, {
          name: precomputed.name,
          seriesAsin: precomputed.seriesAsin,
          seriesTitle: precomputed.seriesTitle,
          books: await refreshStoredRoster(precomputed),
        }),
        true
      )
    }

    // 2) Live resolve (in-memory TTL cache), for a series not yet swept. Cache by
    // series id when we have one so two same-named series can't share an entry.
    // The cache holds the Audible half only; ownership is stamped per response
    // so a book added during the cache's 10 minutes doesn't read as missing.
    const key = `series|${region}|${seriesId || name.toLowerCase()}`
    const cached = cacheGet(key)
    if (cached) {
      return (
        json(res, 200, { ...cached, books: await withFreshOwned(seriesId, cached.books, name) }),
        true
      )
    }

    // Disambiguate by the authors of the books the library already owns here.
    let ownedAuthors = []
    if (seriesId) {
      try {
        const owned = await getOwnedSeriesBooks(seriesId)
        ownedAuthors = [...new Set(owned.map((b) => b.author).filter(Boolean))]
      } catch {
        // ABS db not mounted - fall back to the name-only match.
      }
    }

    const match = await resolveSeriesAsin(name, region, ownedAuthors)
    if (!match) {
      const empty = { name, seriesAsin: null, books: [] }
      cacheSet(key, empty)
      return (json(res, 200, empty), true)
    }
    const books = await fetchSeriesBooks(match.asin, region)
    const out = { name, seriesAsin: match.asin, seriesTitle: match.title, books }
    cacheSet(key, out)
    return (json(res, 200, { ...out, books: await withFreshOwned(seriesId, books, name) }), true)
  }

  return (json(res, 404, { error: 'not_found' }), true)
}
