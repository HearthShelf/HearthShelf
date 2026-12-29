// Cutting an audiobook into short pieces the speech model can take, at quiet spots
// so no word is split.

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'

const RATE = 16000
const BYTES_PER_SEC = RATE * 2
const MIN_SEC = 15
const MAX_SEC = 30
// Loudness is compared in steps of this, over a window of three.
const STEP = RATE / 10

/** Where to end the next piece, in samples: the quietest spot from 15 to 30 s in. */
export function cutPoint(samples) {
  const levels = []
  for (let i = MIN_SEC * RATE; i + STEP <= MAX_SEC * RATE; i += STEP) {
    let sum = 0
    for (let j = i; j < i + STEP; j++) sum += Math.abs(samples[j])
    levels.push(sum)
  }
  let best = 1
  let quietest = Infinity
  for (let i = 1; i < levels.length - 1; i++) {
    const level = levels[i - 1] + levels[i] + levels[i + 1]
    if (level < quietest) {
      quietest = level
      best = i
    }
  }
  return MIN_SEC * RATE + best * STEP + STEP / 2
}

function wav(samples, pad) {
  const missing = pad ? MAX_SEC * BYTES_PER_SEC - samples.length : 0
  const pcm = missing > 0 ? Buffer.concat([samples, Buffer.alloc(missing)]) : samples
  const h = Buffer.alloc(44)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(RATE, 24)
  h.writeUInt32LE(BYTES_PER_SEC, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

/** Yield { file, startSec, endBytes, endSec } for each piece of one audio file,
 *  written into `dir`. Times count from the start of that file. `fromBytes` skips
 *  what an earlier run already did: that part is still decoded, which takes seconds,
 *  because jumping into an MP3 can land in the wrong place. `pad` fills every file up
 *  with silence to the same length: a graphics card prepares itself again, for about a
 *  second, for each length it has not seen. */
export async function* pieces(audioFile, dir, prefix, { signal, fromBytes = 0, pad = false } = {}) {
  const child = spawn(
    process.env.HS_FFMPEG_PATH || 'ffmpeg',
    // prettier-ignore
    ['-v', 'error', '-nostdin', '-i', audioFile, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE),
      '-f', 's16le', '-'],
    { stdio: ['ignore', 'pipe', 'pipe'], signal },
  )
  let said = ''
  child.stderr.on('data', (d) => (said = (said + d).slice(-500)))
  const closed = new Promise((resolve) => {
    child.once('error', (err) => resolve(err))
    child.once('close', (code) =>
      resolve(code === 0 ? null : new Error(said.trim() || 'ffmpeg failed')),
    )
  })

  let n = 0
  let doneBytes = fromBytes
  let toSkip = fromBytes
  const write = async (pcm) => {
    const file = path.join(dir, `${prefix}-${String(++n).padStart(5, '0')}.wav`)
    await fs.writeFile(file, wav(pcm, pad))
    const piece = { file, startSec: doneBytes / BYTES_PER_SEC }
    doneBytes += pcm.length
    return { ...piece, endBytes: doneBytes, endSec: doneBytes / BYTES_PER_SEC }
  }

  const waiting = []
  let size = 0
  try {
    for await (const chunk of child.stdout) {
      const buf = toSkip ? chunk.subarray(toSkip) : chunk
      toSkip -= chunk.length - buf.length
      if (!buf.length) continue
      waiting.push(buf)
      size += buf.length
      if (size < MAX_SEC * BYTES_PER_SEC) continue
      let all = Buffer.concat(waiting)
      while (all.length >= MAX_SEC * BYTES_PER_SEC) {
        // A copy, because 16-bit access needs an even start in memory.
        const head = new Uint8Array(all.subarray(0, MAX_SEC * BYTES_PER_SEC))
        const cut = cutPoint(new Int16Array(head.buffer)) * 2
        yield await write(all.subarray(0, cut))
        all = all.subarray(cut)
      }
      waiting.length = 0
      waiting.push(all)
      size = all.length
    }
    const failed = await closed
    if (failed) throw failed
    const rest = Buffer.concat(waiting)
    if (rest.length > BYTES_PER_SEC / 5) yield await write(rest.subarray(0, rest.length & ~1))
  } finally {
    child.kill('SIGKILL')
  }
}
