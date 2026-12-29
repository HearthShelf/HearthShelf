// Whether a plugin has been added, its settings, and what happened to each book.
// One small JSON file, .state.json, in the folder the plugin keeps its results in.

import fs from 'node:fs/promises'
import path from 'node:path'

export function pluginState(dir) {
  const file = () => path.join(dir(), '.state.json')
  let loaded = null // { path, state }: this process is the only writer
  let writing = Promise.resolve()

  async function get() {
    if (loaded?.path === file()) return loaded.state
    let state = { enabled: false, books: {}, data: {} }
    try {
      const raw = JSON.parse(await fs.readFile(file(), 'utf8'))
      state = { enabled: raw.enabled === true, books: raw.books ?? {}, data: raw.data ?? {} }
    } catch {
      // First use, or a damaged file: start clean and let the next run rebuild it.
    }
    loaded = { path: file(), state }
    return state
  }

  function save() {
    const { path: target, state } = loaded
    const text = JSON.stringify(state)
    writing = writing
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(`${target}.tmp`, text)
        await fs.rename(`${target}.tmp`, target)
      })
    return writing
  }

  return {
    get,

    async setEnabled(enabled) {
      ;(await get()).enabled = enabled
      await save()
    },

    /** Settings and anything else a plugin keeps about itself. */
    async setData(patch) {
      Object.assign((await get()).data, patch)
      await save()
    },

    /**
     * One book's outcome: { status: 'ready' | 'failed' | 'asked', title, reason?,
     * detail?, attempts?, ... }. Null forgets the book.
     */
    async setBook(itemId, book) {
      const state = await get()
      if (book) state.books[itemId] = book
      else delete state.books[itemId]
      await save()
    },

    /** Forget every failure, so the next run tries those books again. */
    async clearFailures() {
      const state = await get()
      for (const [id, b] of Object.entries(state.books)) {
        if (b.status === 'failed') delete state.books[id]
      }
      await save()
    },
  }
}

/** The time on this server, "HH:MM". */
export const clockNow = (d = new Date()) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

/**
 * A plugin's settings, kept in its state's `data` with futureSince: when "new books"
 * was turned on. `apply(current, patch)` is the plugin's own, from core.
 */
export function pluginSettings(state, defaults, apply) {
  // Ones added in a later version get their default.
  const of = (saved) => apply(defaults, saved.data.settings)
  return {
    of,
    /** Returns { before, settings }. */
    async change(patch, now = Date.now()) {
      const before = of(await state.get())
      const settings = apply(before, patch)
      const turnedOn = settings.future && !before.future
      await state.setData({ settings, ...(turnedOn ? { futureSince: now } : {}) })
      return { before, settings }
    },
  }
}

/** Whether the settings cover this book, apart from anything it needs of its own. */
export const isChosen = (book, settings, data, recentIds) =>
  settings.all ||
  (settings.listening && recentIds.has(book.id)) ||
  (settings.future && book.addedAt >= (data.futureSince ?? Infinity))

const timers = new Map() // plugin id -> the timer that starts it when its hours begin

/** Start a plugin's job in `minutes`, or with 0 forget about it. */
export function startIn(id, minutes) {
  clearTimeout(timers.get(id))
  timers.delete(id)
  if (!minutes) return
  const timer = setTimeout(
    async () => {
      const { runJob } = await import('../jobs/runner.js')
      void runJob(id, { trigger: 'schedule' }).catch(() => {})
    },
    minutes * 60 * 1000,
  )
  timer.unref?.()
  timers.set(id, timer)
}
