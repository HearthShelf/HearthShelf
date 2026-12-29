// Whether a plugin has been added, and what happened to each book it worked on.
// One small JSON file, .state.json, in the folder the plugin keeps its results in.

import fs from 'node:fs/promises'
import path from 'node:path'

export function pluginState(dir) {
  const file = () => path.join(dir(), '.state.json')
  let loaded = null // { path, state }: this process is the only writer
  let writing = Promise.resolve()

  async function get() {
    if (loaded?.path === file()) return loaded.state
    let state = { enabled: false, books: {} }
    try {
      const raw = JSON.parse(await fs.readFile(file(), 'utf8'))
      state = { enabled: raw.enabled === true, books: raw.books ?? {} }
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
