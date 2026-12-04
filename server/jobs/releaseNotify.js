// Release-notification job: walks every user's subscriptions and delivers the
// three signals to the user's chosen destinations - a followed book is now in the ABS library
// ("available"), its Audible release date has arrived ("release"), or it's within
// the user's reminder window ("reminder"). Each signal fires at most once per
// book, tracked in the subscription's notified_json. Per-user preferences come
// from the settings catalog (notify* keys). Runs after the series-roster sweep
// (scheduled alongside it) so the library-owned view is fresh.

import { getServerId } from '../db.js'
import { getUserSetting } from '../settings.js'
import { absDbAvailable, getUserEmail } from '../lib/absdb.js'
import { loadOwnedLookup } from '../lib/ownedLookup.js'
import { getSeriesRoster, getSeriesRosterByAsin } from '../lib/seriesRosterStore.js'
import {
  allSubscriptions,
  markSubscriptionAvailable,
  setSubscriptionNotified,
  listPushTokens,
  deletePushToken,
} from '../lib/subscriptionsStore.js'
import { sendPushMessages } from '../lib/expoPush.js'
import { sendTransactionalEmail } from '../lib/emailRelay.js'
import { createNotification } from '../notifications.js'
import { renderEmail } from '../lib/emailTemplate.js'
import { remoteBookEmailMedia } from '../lib/emailMedia.js'
import { notifyPrefsFor, shouldNotify } from '../lib/notificationPrefs.js'

const APP_ORIGIN = (process.env.HS_APP_ORIGIN || 'https://app.hearthshelf.com').replace(/\/$/, '')

const DAY = 86_400_000

// "Now in your library" is news only when the book actually ARRIVED recently.
// Ownership matching gets smarter over time (ASIN, then series slots, then
// title + author), and each improvement suddenly "finds" books that were on the
// shelf for months. Announcing those sent every reader one email per old book
// (Dec 2026). So an availability alert also needs the library to have gained
// the book within this window, and not before the reader followed it.
const ARRIVAL_WINDOW_MS = 7 * DAY

// The most email (and, separately, push) alerts one reader gets from one run.
// Anything past it is folded into a single summary, so whatever the next
// unforeseen bulk change is, it costs a reader one extra message, not dozens.
const PER_RUN_LIMIT = 3

/** Did the library gain this book recently enough to announce it? */
export function isFreshArrival(addedAt, followedAt, now) {
  if (addedAt == null) return false // only a dateless match: no evidence it is new
  if (addedAt < now - ARRIVAL_WINDOW_MS) return false
  // Already on the shelf when they followed it: nothing arrived for them.
  if (followedAt && addedAt < followedAt - DAY) return false
  return true
}

function releaseMs(sub) {
  const raw = sub.publicationDatetime || sub.releaseDate
  if (!raw) return null
  const t = Date.parse(raw)
  return Number.isNaN(t) ? null : t
}
function daysUntil(sub, now) {
  const ms = releaseMs(sub)
  if (ms === null) return null
  return Math.ceil((ms - now) / DAY)
}

// Decide which one-shot alert (if any) a book subscription should fire now.
// Returns { signal, title, body } or null. `owned` = the book is in ABS;
// `fresh` = it arrived recently (see isFreshArrival).
export function decideBookPush(sub, prefs, owned, now, fresh = true) {
  const notified = sub.notified || {}
  // 1) Available in library - the strongest signal, supersedes the others.
  if (owned && fresh && prefs.types.release.availableInLibrary && !notified.available) {
    return {
      signal: 'available',
      title: 'Ready to listen',
      body: `${sub.title} is now in your library.`,
    }
  }
  if (owned) return null // owned but that alert already fired (or is off)

  const d = daysUntil(sub, now)
  if (d === null) return null
  // 2) Release day (d <= 0 means out today / past but not yet synced to ABS).
  if (d <= 0 && prefs.types.release.onReleaseDate && !notified.release) {
    return {
      signal: 'release',
      title: 'Out today',
      body: `${sub.title} releases today on Audible.`,
    }
  }
  // 3) Early reminder, within the reminder window (but not on release day).
  if (
    d > 0 &&
    prefs.types.release.reminderDaysBefore > 0 &&
    d <= prefs.types.release.reminderDaysBefore &&
    !notified.reminder
  ) {
    return {
      signal: 'reminder',
      title: 'Coming soon',
      body: `${sub.title} releases in ${d} day${d === 1 ? '' : 's'}.`,
    }
  }
  return null
}

export async function runReleaseNotify(logger) {
  const serverId = await getServerId()
  const subs = await allSubscriptions(serverId)
  if (subs.length === 0) {
    logger.info('No subscriptions to check.')
    return 'No subscriptions'
  }

  // Library-owned ASIN set (best-effort; without the ABS db we can still do the
  // release-date / reminder alerts, just not "available in library").
  // Ownership is matched by ASIN, series-roster slot, or title + author - see
  // lib/ownedLookup.js for why ASIN alone left owned books stuck as upcoming.
  const owns = (await absDbAvailable())
    ? await loadOwnedLookup()
    : { hasAsin: () => false, has: () => false, addedAt: () => null }
  const now = Date.now()

  // Cache per-user prefs + push tokens across that user's subscriptions.
  const prefsCache = new Map()
  const tokensCache = new Map()
  const emailCache = new Map()
  const getPrefs = async (userId) => {
    if (!prefsCache.has(userId)) prefsCache.set(userId, await notifyPrefsFor(serverId, userId))
    return prefsCache.get(userId)
  }
  const getTokens = async (userId) => {
    if (!tokensCache.has(userId)) tokensCache.set(userId, await listPushTokens(serverId, userId))
    return tokensCache.get(userId)
  }
  const getEmail = async (userId) => {
    if (!emailCache.has(userId)) emailCache.set(userId, await getUserEmail(userId))
    return emailCache.get(userId)
  }

  let pushed = 0
  let inboxed = 0
  let emailed = 0
  let quiet = 0
  const invalidTokens = new Set()
  // Per reader, this run: how many emails/pushes went out, and what was held
  // back past PER_RUN_LIMIT for the closing summary.
  const emailsSent = new Map()
  const pushesSent = new Map()
  const heldEmail = new Map()
  const heldPush = new Map()
  const hold = (map, userId, entry) => {
    if (!map.has(userId)) map.set(userId, [])
    map.get(userId).push(entry)
  }

  const deliver = async ({
    userId,
    entityId,
    asin,
    signal,
    title,
    body,
    bookTitle,
    bookAuthor,
    coverArtUrl,
    prefs,
  }) => {
    const data = { asin, signal }
    if (shouldNotify(prefs, 'release', 'inApp')) {
      await createNotification(serverId, userId, {
        kind: 'release',
        entityId,
        title,
        body,
        data,
      })
      inboxed += 1
    }
    // Push is its own channel now - a reader can keep the tray but silence the
    // phone, which the old combined notifyInApp flag made impossible.
    if (shouldNotify(prefs, 'release', 'push')) {
      const tokens = await getTokens(userId)
      if (tokens.length && (pushesSent.get(userId) ?? 0) >= PER_RUN_LIMIT) {
        hold(heldPush, userId, { title, body, bookTitle })
      } else if (tokens.length) {
        pushesSent.set(userId, (pushesSent.get(userId) ?? 0) + 1)
        const { sent, invalidTokens: bad } = await sendPushMessages(
          tokens.map((token) => ({
            to: token.token,
            title,
            body,
            channelId: 'releases',
            data: { kind: 'release', ...data },
          })),
        )
        pushed += sent
        bad.forEach((token) => invalidTokens.add(token))
      }
    }
    if (shouldNotify(prefs, 'release', 'email') && (emailsSent.get(userId) ?? 0) >= PER_RUN_LIMIT) {
      hold(heldEmail, userId, { title, body, bookTitle })
    } else if (shouldNotify(prefs, 'release', 'email')) {
      emailsSent.set(userId, (emailsSent.get(userId) ?? 0) + 1)
      const to = await getEmail(userId)
      const href = asin
        ? `${APP_ORIGIN}/upcoming/${encodeURIComponent(asin)}`
        : `${APP_ORIGIN}/upcoming`
      const book = await remoteBookEmailMedia(bookTitle, bookAuthor, coverArtUrl)
      const result = await sendTransactionalEmail({
        to,
        subject: `${title}: ${body}`,
        ...renderEmail({
          title,
          body,
          book,
          notificationType: 'release',
          actionUrl: href,
          actionLabel: signal === 'available' ? 'Start listening' : 'View the book',
        }),
      })
      if (result.sent) emailed += 1
    }
  }

  for (const sub of subs) {
    try {
      const prefs = await getPrefs(sub.userId)
      if (!prefs.types.release.enabled) continue

      // Book subscription: the awaited book itself.
      if (sub.kind === 'book' && sub.asin) {
        const owned = owns.has({ asin: sub.asin, title: sub.title, author: sub.author })
        // Persist availability the first time we see it owned (even if the alert
        // is off), so the app can reflect "available now".
        if (owned && !sub.available) {
          await markSubscriptionAvailable(serverId, sub.userId, sub.id, now)
          sub.available = true
        }
        const fresh =
          owned &&
          isFreshArrival(
            owns.addedAt({ asin: sub.asin, title: sub.title, author: sub.author }),
            sub.createdAt,
            now,
          )
        // Owned but not a recent arrival: the book was already on the shelf and
        // only now MATCHES. Record it as announced so it never fires, silently.
        if (owned && !fresh && !(sub.notified || {}).available) {
          const notified = { ...(sub.notified || {}), available: now, availableQuiet: true }
          await setSubscriptionNotified(sub.serverId ?? serverId, sub.userId, sub.id, notified)
          sub.notified = notified
          quiet += 1
        }
        const decision = decideBookPush(sub, prefs, owned, now, fresh)
        if (decision) {
          await deliver({
            userId: sub.userId,
            entityId: `${sub.id}:${decision.signal}`,
            asin: sub.asin,
            signal: decision.signal,
            title: decision.title,
            body: decision.body,
            bookTitle: sub.title,
            bookAuthor: sub.author,
            coverArtUrl: sub.coverArtUrl,
            prefs,
          })
          // Mark the signal fired regardless of destination availability, so it
          // doesn't retry forever for a user with no email or registered device.
          const notified = { ...(sub.notified || {}), [decision.signal]: now }
          await setSubscriptionNotified(sub.serverId ?? serverId, sub.userId, sub.id, notified)
          sub.notified = notified
        }
      }

      // Series subscription: notify when a NEW book in the series lands in ABS.
      // Tracked per-asin in notified_json so each book alerts at most once.
      if (sub.kind === 'series' && sub.seriesTitle) {
        // Prefer the subscription's resolved series ASIN - a name can match two
        // distinct series, and the name lookup returns null when it's ambiguous.
        const roster = sub.seriesAsin
          ? await getSeriesRosterByAsin(sub.seriesAsin)
          : await getSeriesRoster(sub.seriesTitle)
        const books = roster?.books ?? []
        const notified = { ...(sub.notified || {}) }
        let changed = false
        // Ownership used to be ASIN-only, so books matched only by title or slot
        // were never seen. The first pass with the wider matching records those
        // quietly: they were already on the shelf, and announcing each as "New in
        // your series" would be a burst of false news.
        const catchUp = !notified.ownedByTitleSeeded
        for (const b of books) {
          if (!b.asin) continue
          const key = `book:${String(b.asin).toLowerCase()}`
          const owned = owns.has({ asin: b.asin, title: b.title, author: b.author ?? sub.author })
          if (catchUp && owned && !notified[key] && !owns.hasAsin(b.asin)) {
            notified[key] = now
            changed = true
            continue
          }
          // Same rule as single books: announce only a real, recent arrival.
          if (
            owned &&
            !notified[key] &&
            !isFreshArrival(
              owns.addedAt({ asin: b.asin, title: b.title, author: b.author ?? sub.author }),
              sub.createdAt,
              now,
            )
          ) {
            notified[key] = now
            changed = true
            quiet += 1
            continue
          }
          if (owned && prefs.types.release.availableInLibrary && !notified[key]) {
            await deliver({
              userId: sub.userId,
              entityId: `${sub.id}:${key}`,
              asin: b.asin,
              signal: 'series-available',
              title: 'New in your series',
              body: `${b.title} (${sub.seriesTitle}) is now in your library.`,
              bookTitle: b.title,
              bookAuthor: b.author ?? sub.author,
              coverArtUrl: b.coverArtUrl,
              prefs,
            })
            notified[key] = now
            changed = true
          }
        }
        if (catchUp) {
          notified.ownedByTitleSeeded = now
          changed = true
        }
        if (changed) {
          await setSubscriptionNotified(sub.serverId ?? serverId, sub.userId, sub.id, notified)
          sub.notified = notified
        }
      }
    } catch (err) {
      logger.warn(`subscription ${sub.id}: ${String(err?.message ?? err)}`)
    }
  }

  // One summary per reader for whatever went past the per-run limit.
  const listOf = (held) => {
    const names = held.map((h) => h.bookTitle).filter(Boolean)
    const shown = names.slice(0, 8).join(', ')
    return names.length > 8 ? `${shown} and ${names.length - 8} more` : shown
  }
  for (const [userId, held] of heldEmail) {
    try {
      const to = await getEmail(userId)
      const title = `${held.length} more book updates`
      const body = `Also new for you: ${listOf(held)}.`
      const result = await sendTransactionalEmail({
        to,
        subject: title,
        ...renderEmail({
          title,
          body,
          notificationType: 'release',
          actionUrl: `${APP_ORIGIN}/upcoming`,
          actionLabel: 'See them all',
        }),
      })
      if (result.sent) emailed += 1
    } catch (err) {
      logger.warn(`summary email for ${userId}: ${String(err?.message ?? err)}`)
    }
  }
  for (const [userId, held] of heldPush) {
    try {
      const tokens = await getTokens(userId)
      if (!tokens.length) continue
      const { sent, invalidTokens: bad } = await sendPushMessages(
        tokens.map((token) => ({
          to: token.token,
          title: `${held.length} more book updates`,
          body: listOf(held),
          channelId: 'releases',
          data: { kind: 'release', signal: 'summary' },
        })),
      )
      pushed += sent
      bad.forEach((token) => invalidTokens.add(token))
    } catch (err) {
      logger.warn(`summary push for ${userId}: ${String(err?.message ?? err)}`)
    }
  }
  const heldCount = [...heldEmail.values()].reduce((n, h) => n + h.length, 0)
  if (heldCount) logger.warn(`${heldCount} email alert(s) past the per-run limit were sent as summaries`)

  // Prune tokens Expo rejected as no-longer-registered.
  for (const tok of invalidTokens) {
    try {
      await deletePushToken(serverId, tok)
    } catch {
      // best-effort
    }
  }

  return `Checked ${subs.length} subscriptions; inbox ${inboxed}, email ${emailed}, push ${pushed}, recorded quietly ${quiet} (already on the shelf)`
}
