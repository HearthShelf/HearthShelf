// Where a half-done book is kept, so one stopped by the clock, a more urgent book or
// a restart goes on from there. One JSON file per book under the tool's folder:
// removing the plugin removes them.

import fs from 'node:fs/promises'
import path from 'node:path'
import { includedAudioFiles } from './partPlan.js'
import { toolDir } from './audioTextTool.js'

const dir = () => path.join(toolDir(), 'partial')
const fileFor = (id) => path.join(dir(), `${id}.json`)

/** Changes when the book's audio does. */
export const audioKey = (item) =>
  JSON.stringify(includedAudioFiles(item).map((f) => [f.ino, f.metadata?.size, f.duration]))

/** { words, track, bytes, sec }: what was heard, and how far that is. */
export async function loadPartial(id, key) {
  try {
    const saved = JSON.parse(await fs.readFile(fileFor(id), 'utf8'))
    if (saved.key !== key) return null
    const words = saved.words.map(([text, at, end]) => ({ text, at, end }))
    return { words, track: saved.track, bytes: saved.bytes, sec: saved.sec }
  } catch {
    return null
  }
}

export async function savePartial(id, key, { words, track, bytes, sec }) {
  // Before anything is waited for: the caller goes on adding to `words`.
  const text = JSON.stringify({
    key,
    track,
    bytes,
    sec,
    words: words.map((w) => [w.text, w.at, w.end]),
  })
  await fs.mkdir(dir(), { recursive: true })
  await fs.writeFile(`${fileFor(id)}.tmp`, text)
  await fs.rename(`${fileFor(id)}.tmp`, fileFor(id))
}

export const dropPartial = (id) => fs.rm(fileFor(id), { force: true })
