import {
  buildRecap,
  finishedFromProgress,
  type ABSListeningStats,
  type ABSMediaProgress,
  type HSProfileResponse,
} from '@hearthshelf/core'

interface Book {
  id: string
  title: string
  runtime: number
  author: string
  narrators: string[]
}
type Person = { name: string; count: number }

function top(names: string[]): Person | undefined {
  const counts = new Map<string, number>()
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)[0]
}

export function buildYears(
  stats: Pick<ABSListeningStats, 'days' | 'items'>,
  progress: ABSMediaProgress[],
  ratings: Record<string, number>,
  profile?: HSProfileResponse,
  now = new Date(),
) {
  const current = now.getFullYear()
  const days = stats.days ?? {}
  const finished = finishedFromProgress(progress ?? []).filter(
    (b) => b.finishedAt > 0 && b.finishedAt <= now.getTime(),
  )
  const runtimes = new Map(
    (progress ?? [])
      .filter((p) => !p.episodeId && p.isFinished && p.duration > 0 && Number.isFinite(p.duration))
      .map((p) => [p.libraryItemId, p.duration]),
  )
  const items = new Map(
    Object.entries(stats.items ?? {}).map(([key, item]) => [item.id || key, item.mediaMetadata]),
  )
  const titles = new Map(
    (profile?.isMe ? (profile.finished ?? []) : []).map((b) => [b.libraryItemId, b.title]),
  )
  const years = new Set([current, ...finished.map((b) => new Date(b.finishedAt).getFullYear())])
  for (const [key, value] of Object.entries(days))
    if (value > 0 && /^\d{4}-\d\d-\d\d$/.test(key)) years.add(Number(key.slice(0, 4)))
  return [...years]
    .filter((y) => y >= 1970 && y <= current)
    .sort((a, b) => b - a)
    .map((year) => {
      const recap = buildRecap(days, finished, {
        kind: 'year',
        start: new Date(year, 0, 1),
        end: year === current ? now : new Date(year, 11, 31),
        label: String(year),
      })
      const calendar = Array<number>(12).fill(0)
      const weekdays = Array<number>(7).fill(0)
      for (const [key, value] of Object.entries(days)) {
        if (!key.startsWith(year + '-') || value <= 0) continue
        const date = new Date(key + 'T00:00:00')
        if (!Number.isFinite(date.getTime()) || date > now) continue
        calendar[date.getMonth()] += value
        weekdays[(date.getDay() + 6) % 7] += value
      }
      const books: Book[] = recap.finishedItemIds.map((id) => {
        const m = items.get(id)
        return {
          id,
          title: m?.title || titles.get(id) || '',
          runtime: runtimes.get(id) ?? 0,
          author: m?.authorName || m?.authors?.map((a) => a.name).join(', ') || '',
          narrators: m?.narrators?.length ? m.narrators : [m?.narratorName || ''],
        }
      })
      const timed = books.filter((b) => b.runtime > 0).sort((a, b) => a.runtime - b.runtime)
      const summary = profile?.isMe
        ? profile.yearsInReview?.find((y) => y.year === year)
        : undefined
      const counts = [0, 0, 0, 0, 0]
      for (const b of books) {
        const r = Math.round(ratings[b.id] ?? 0)
        if (r >= 1 && r <= 5) counts[r - 1]++
      }
      const rated = counts.reduce((sum, n) => sum + n, 0)
      const rating = rated
        ? { average: counts.reduce((sum, n, k) => sum + n * (k + 1), 0) / rated, counts, rated }
        : null
      const pick = rating ? undefined : books[0]
      const longest = timed.at(-1),
        shortest = timed[0]
      const feature = pick && { title: pick.title, author: pick.author }
      const author = summary?.topAuthor ?? top(books.map((b) => b.author))
      const narrator = summary?.topNarrator ?? top(books.flatMap((b) => b.narrators))
      const covers: Record<number, string> = {}
      if (pick) covers[4] = pick.id
      if (longest) covers[7] = longest.id
      if (shortest) covers[8] = shortest.id
      return {
        year,
        books: books.length,
        seconds: recap.seconds,
        days: recap.activeDays,
        streak: recap.longestStreak,
        month: recap.busiestMonth,
        calendar,
        weekdays,
        weekday: recap.favouriteWeekday,
        peak: recap.biggestDay,
        author,
        authorTitles:
          author && author.count > 10
            ? [
                ...new Set(
                  books
                    .filter((b) => b.author.trim() === author.name.trim())
                    .map((b) => b.title.trim())
                    .filter(Boolean),
                ),
              ].slice(0, 24)
            : [],
        narrator,
        feature,
        rating,
        longest:
          longest?.title ||
          (summary?.longest?.durationSec === longest?.runtime ? summary?.longest?.title : '') ||
          '',
        shortest:
          shortest?.title ||
          (summary?.shortest?.durationSec === shortest?.runtime ? summary?.shortest?.title : '') ||
          '',
        lengths: [
          longest?.runtime ?? 0,
          shortest?.runtime ?? 0,
          timed.length ? timed.reduce((sum, b) => sum + b.runtime, 0) / timed.length : 0,
        ],
        timed: timed.length,
        covers,
      }
    })
}
export type ReviewYear = ReturnType<typeof buildYears>[number]
