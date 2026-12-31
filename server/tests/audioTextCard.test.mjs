import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'hs-card-'))
process.env.QG_DATA_DIR = data
const { cardFiles, cardProblem, chooseDevice, readCard } = await import('../lib/audioTextCard.js')
const { pieces } = await import('../lib/audioTextAudio.js')
const { carryOn, readResult } = await import('../lib/audioTextTool.js')
const { closeDb } = await import('../db.js')
test.after(async () => {
  closeDb()
  await fs.rm(data, { recursive: true, force: true }).catch(() => {})
})

test('the card is read from what the driver prints', () => {
  const card = readCard('NVIDIA GeForce RTX 5050, 8151, 2933, 595.112.07\nOther, 1, 1, 1\n')
  assert.deepEqual(card, { name: 'NVIDIA GeForce RTX 5050', total: 8151, free: 2933, driver: 595 })
  assert.equal(readCard('No devices were found'), null)
  assert.equal(readCard(''), null)
})

test('a card is only used when it can do the work', () => {
  const card = { name: 'x', total: 8151, free: 2933, driver: 595 }
  assert.equal(cardProblem(card), null)
  assert.equal(cardProblem({ ...card, free: 600 }), 'busy')
  assert.equal(cardProblem({ ...card, free: 600 }, { inUse: true }), null)
  assert.equal(cardProblem({ ...card, total: 2048 }), 'too_small')
  assert.equal(cardProblem({ ...card, driver: 470 }), 'driver')
  assert.equal(cardProblem(card, { failed: true }), 'failed')
})

test('auto falls back to the processor, a fixed choice does not', () => {
  const good = { name: 'x', problem: null }
  const busy = { name: 'x', problem: 'busy' }
  assert.deepEqual(
    [good, busy, null].map((c) => chooseDevice('auto', c)),
    ['gpu', 'cpu', 'cpu'],
  )
  assert.equal(chooseDevice('cpu', good), 'cpu')
  assert.equal(chooseDevice('gpu', null), 'gpu')
})

test('a result with impossible numbers and unknown sounds is still read', () => {
  const line =
    '{"text": "My nan, she<unk>", "timestamps": [0.1, 0.2, 30.00], "tokens":[" My", " nan,", "<unk>"], "ys_log_probs": [-0.1, nan, -inf], "words": []}'
  assert.deepEqual(readResult(line), { tokens: [' My', ' nan,'], timestamps: [0.1, 0.2] })
})

test('a crash part of the way goes on from there, a crash at the start does not', async () => {
  const crash = () => Object.assign(new Error('stopped (SIGSEGV)'), { crashed: true })
  const run = async (perRun, failWith = crash) => {
    const seen = []
    let restarts = 0
    const once = async (wavs, { onResult }) => {
      const n = Math.min(perRun, wavs.length)
      for (let i = 0; i < n; i++) onResult(i, wavs[i])
      if (n < wavs.length) throw failWith()
    }
    const error = await carryOn(once, ['a', 'b', 'c', 'd', 'e'], {
      onResult: (i, r) => seen.push(`${i}${r}`),
      onRestart: () => restarts++,
    }).catch((err) => err)
    return { seen: seen.join(' '), restarts, failed: !!error }
  }
  assert.deepEqual(await run(2), { seen: '0a 1b 2c 3d 4e', restarts: 2, failed: false })
  assert.deepEqual(await run(0), { seen: '', restarts: 0, failed: true })
  const other = await run(2, () => new Error('no memory'))
  assert.deepEqual(other, { seen: '0a 1b', restarts: 0, failed: true })
})

test('everything the card needs is pinned', () => {
  for (const f of cardFiles('/x', '2.0.4', 'https://example.test')) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/)
    assert.ok(f.size > 0 && (f.dest || f.unpack.members.every((m) => m.size > 0)))
  }
})

test('padding makes the pieces the same length without moving them', async (t) => {
  const ffmpeg = process.env.HS_FFMPEG_PATH || 'ffmpeg'
  if (spawnSync(ffmpeg, ['-version']).error) return t.skip('no ffmpeg here')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hs-pad-'))
  const source = path.join(dir, 'a.wav')
  spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=70', source])
  const cut = async (pad) => {
    const out = []
    for await (const { file, ...at } of pieces(source, dir, `p${pad}`, { pad })) {
      out.push({ ...at, size: (await fs.stat(file)).size })
    }
    return out
  }
  const plain = await cut(false)
  const padded = await cut(true)
  assert.ok(padded.length > 2 && padded.every((p) => p.size === 960044))
  const times = (list) => list.map(({ size, ...at }) => (void size, at))
  assert.deepEqual(times(padded), times(plain))
  await fs.rm(dir, { recursive: true, force: true })
})
