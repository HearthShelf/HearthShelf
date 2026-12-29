// Whether Read+Listen has been added to this server, and what happened to each
// book. One small JSON file beside the timings (readalong/.state.json): it only
// matters together with them, so it is lost and rebuilt with them.

import fs from 'node:fs/promises'
import path from 'node:path'
import { readAlongDir } from './readAlongStore.js'

const file = () => path.join(readAlongDir(), '.state.json')

const EMPTY = { enabled: false, books: {} }

let loaded = null // { path, state }: this process is the only writer
let writing = Promise.resolve()

export async function getReadAlongState() {
  if (loaded?.path === file()) return loaded.state
  let state = structuredClone(EMPTY)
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

export async function setReadAlongEnabled(enabled) {
  const state = await getReadAlongState()
  state.enabled = enabled
  await save()
}

/**
 * One book's outcome: { status: 'ready' | 'failed', title, reason?, detail?,
 * attempts?, updatedAt (ABS's stamp for the item), source }.
 */
export async function setBookState(itemId, book) {
  const state = await getReadAlongState()
  if (book) state.books[itemId] = book
  else delete state.books[itemId]
  await save()
}

/** Forget every failure, so the next run tries those books again. */
export async function clearFailures() {
  const state = await getReadAlongState()
  for (const [id, b] of Object.entries(state.books)) {
    if (b.status === 'failed') delete state.books[id]
  }
  await save()
}
