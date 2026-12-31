const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** Is `now` between two "HH:MM" times? The range may cross midnight. */
export function inQuietHours(now: Date, start: string, end: string): boolean {
  const cur = now.getHours() * 60 + now.getMinutes()
  const from = minutesOf(start)
  const to = minutesOf(end)
  if (from === to) return false
  return from < to ? cur >= from && cur < to : cur >= from || cur < to
}
