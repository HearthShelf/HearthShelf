// The program that matches an ebook to its audiobook for Read+Listen.
//
// It is `estie`, the command-line aligner from the Storyteller project (GPL-3.0,
// https://gitlab.com/storyteller-platform/storyteller). HearthShelf does not
// contain it: when an admin adds Read+Listen, the server downloads a pinned
// build from that project, plus a speech model, and runs it as a separate
// program, the way it runs ffmpeg. Everything lives under QG_DATA_DIR/readalong-tool and
// deleting that folder removes it.
//
// The version, sizes and checksums below are pinned: a file that differs in any
// way is refused. To move to a newer build, change them together.

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const REGISTRY = 'https://gitlab.com/api/v4/projects/67994333/packages'
export const TOOL_VERSION = '0.1.3'

const BINARIES = {
  'linux-x64': {
    file: 'estie-linux-x64',
    size: 211859352,
    sha256: 'e58d108462ec10f8419ecfdb1425672c017af40bfeee4deb31c381d9e4692880',
  },
  'linux-arm64': {
    file: 'estie-linux-arm64',
    size: 191295984,
    sha256: 'c6c18fa10a25f666cc71fb82545d952677d0adcc7978078f0fc881c0c46d0032',
  },
  // For running the server outside Docker while developing.
  'win32-x64': {
    file: 'estie-windows-x64.exe',
    size: 174782464,
    sha256: '158c8a2450b4793912cdb7eb0db7083d910c9e5017a9bbcf7b378555bc2e32e4',
  },
}

// The speech models, one per language. To add one: its files must be in the shape
// scripts/readalong-model/convert.py produces, `family` and `code` are what the
// program calls it, and its licence must allow anyone to use and share it (the
// program's own default model is for non-commercial use only).
const MODELS = [
  {
    // NVIDIA's Citrinet 256, CC-BY 4.0, converted by us. Letter-based models are
    // the only kind the program can match against text, and it knows them all by
    // this family name.
    family: 'quartznet15x5',
    code: 'en',
    speaks: /^en(g|glish)?([-_ (]|$)/i,
    credit: { name: 'Citrinet 256', by: 'NVIDIA', license: 'CC-BY 4.0', changed: true },
    file: 'model.onnx',
    url: 'https://github.com/HearthShelf/readalong-models/releases/download/citrinet256-en-1/model.onnx',
    size: 40492905,
    sha256: '81ec532c3cd4ffd59cf9b773e38a978ceb3668807c918fee9a45cae7e204464c',
    config: {
      architecture: 'quartznet15x5',
      sampleRate: 16000,
      melBins: 80,
      windowSamples: 400,
      samplesPerFrame: 160,
      blank: 28,
      classes: 29,
    },
    vocabulary: ['\u2581', ...'abcdefghijklmnopqrstuvwxyz', "'", '<blk>'],
  },
]

/** The model for a language as books spell it ("en-US", "English"), or null. */
export const modelFor = (language) => MODELS.find((m) => m.speaks.test(language.trim())) ?? null
export const modelArgs = (model) => ['--model', model.family, '--language', model.code]
export const modelCredits = () => MODELS.map((m) => m.credit)

const DOWNLOAD_ATTEMPTS = 3
const DOWNLOAD_STALL_MS = 60 * 1000

export class ToolError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const dataDir = () => process.env.QG_DATA_DIR || '/app/data'
export const toolDir = () => path.join(dataDir(), 'readalong-tool')
const homeDir = () => path.join(toolDir(), 'home')
const platformKey = () => `${process.platform}-${process.arch}`

// The program looks for its models in the user's data folder, so it is given a
// home of its own instead of the server's.
function modelDir(model) {
  const base =
    process.platform === 'win32'
      ? path.join(homeDir(), 'AppData', 'Local')
      : path.join(homeDir(), 'data')
  return path.join(base, 'ghost-story', 'models', `${model.family}-${model.code}`)
}

function wantedFiles() {
  const bin = BINARIES[platformKey()]
  if (!bin) return []
  return [
    {
      ...bin,
      url: `${REGISTRY}/generic/estie/${TOOL_VERSION}/${bin.file}`,
      dest: path.join(toolDir(), `estie-${TOOL_VERSION}${path.extname(bin.file)}`),
      executable: true,
    },
    ...MODELS.map((m) => ({
      file: m.file,
      size: m.size,
      sha256: m.sha256,
      url: m.url,
      dest: path.join(modelDir(m), m.file),
    })),
  ]
}

export const downloadSize = () => wantedFiles().reduce((n, f) => n + f.size, 0)

const isMusl = () =>
  process.platform === 'linux' && !process.report?.getReport?.().header?.glibcVersionRuntime

// The program needs glibc, which Alpine (our image) does not have. The image
// carries a copy (see the Dockerfile) that only this program is started with.
function glibcLoader() {
  const dir = process.env.HS_GLIBC_DIR || '/usr/local/lib/hearthshelf/glibc'
  const name = process.arch === 'arm64' ? 'ld-linux-aarch64.so.1' : 'ld-linux-x86-64.so.2'
  return { dir, loader: path.join(dir, name) }
}

/** Null when this machine can run it, else why not. */
export function unsupportedReason() {
  if (!BINARIES[platformKey()]) return 'platform'
  if (isMusl() && !fs.existsSync(glibcLoader().loader)) return 'image_outdated'
  return null
}

export function isInstalled() {
  const files = wantedFiles()
  return (
    files.length > 0 &&
    files.every((f) => fs.statSync(f.dest, { throwIfNoEntry: false })?.size === f.size)
  )
}

async function sha256Of(file, signal) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk)
  return hash.digest('hex')
}

/** Stream a URL to disk. `onBytes` gets each chunk's size. Aborts when nothing
 *  arrives for a minute, so a dead connection cannot hang the job. */
export async function downloadTo(url, dest, { headers, signal, onBytes } = {}) {
  const stall = new AbortController()
  let timer
  const alive = () => {
    clearTimeout(timer)
    timer = setTimeout(
      () => stall.abort(new Error('the download stopped responding')),
      DOWNLOAD_STALL_MS,
    )
  }
  alive()
  const either = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal
  const out = await fsp.open(dest, 'w')
  try {
    const res = await fetch(url, { headers, signal: either })
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`)
    for await (const chunk of res.body) {
      alive()
      await out.writeFile(chunk)
      onBytes?.(chunk.length)
    }
  } finally {
    clearTimeout(timer)
    await out.close()
  }
}

async function fetchPinned(file, { signal, onProgress }) {
  const part = `${file.dest}.part`
  let lastError
  for (let attempt = 0; attempt < DOWNLOAD_ATTEMPTS; attempt++) {
    let got = 0
    try {
      await downloadTo(file.url, part, {
        signal,
        onBytes: (n) => {
          got += n
          onProgress(got)
        },
      })
      if (got !== file.size || (await sha256Of(part, signal)) !== file.sha256) {
        throw new ToolError('checksum', `${file.file} is not the file HearthShelf expects`)
      }
      if (file.executable) await fsp.chmod(part, 0o755)
      await fsp.rename(part, file.dest)
      return
    } catch (err) {
      await fsp.rm(part, { force: true })
      if (signal?.aborted || err.code === 'checksum' || err.code === 'ENOSPC') throw err
      lastError = err
    }
  }
  throw new ToolError(
    'download',
    `Could not download ${file.file}: ${lastError?.message ?? lastError}`,
  )
}

/** Download whatever is missing. `onProgress(doneBytes, totalBytes)`. */
export async function installTool({ signal, onProgress = () => {} } = {}) {
  const why = unsupportedReason()
  if (why) throw new ToolError(why, `Read+Listen cannot run on this server (${why})`)
  for (const model of MODELS) {
    const at = (name) => path.join(modelDir(model), name)
    await fsp.mkdir(modelDir(model), { recursive: true })
    await fsp.writeFile(at('config.json'), JSON.stringify(model.config))
    await fsp.writeFile(at('vocab.txt'), model.vocabulary.map((t, i) => `${t} ${i}\n`).join(''))
    // The program only checks that this exists before using model.onnx, and would
    // otherwise replace the whole model with a download of its own.
    await fsp.writeFile(at('model.safetensors'), '')
  }
  const total = downloadSize()
  let before = 0
  for (const file of wantedFiles()) {
    if (fs.statSync(file.dest, { throwIfNoEntry: false })?.size !== file.size) {
      await fetchPinned(file, { signal, onProgress: (n) => onProgress(before + n, total) })
    }
    before += file.size
    onProgress(before, total)
  }
  // Builds left behind by an earlier pinned version.
  const keep = path.basename(wantedFiles()[0].dest)
  for (const name of await fsp.readdir(toolDir())) {
    if (name.startsWith('estie-') && name !== keep) {
      await fsp.rm(path.join(toolDir(), name), { force: true })
    }
  }
}

export const removeTool = () => fsp.rm(toolDir(), { recursive: true, force: true })

/**
 * Run the program once. It gets a bare environment (none of the server's keys)
 * and the lowest CPU priority, so playback and browsing always come first.
 * `onPercent` receives its progress, 0 to 100.
 */
export function runTool(args, { scratch, signal, onPercent } = {}) {
  const exe = wantedFiles()[0].dest
  let command = exe
  let argv = args
  if (isMusl()) {
    const { dir, loader } = glibcLoader()
    command = loader
    argv = ['--library-path', dir, exe, ...args]
  }
  const ffmpeg = process.env.HS_FFMPEG_PATH
  const env = {
    PATH: [ffmpeg && path.isAbsolute(ffmpeg) ? path.dirname(ffmpeg) : '', process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter),
    HOME: homeDir(),
    USERPROFILE: homeDir(),
    XDG_DATA_HOME: path.join(homeDir(), 'data'),
    STORYTELLER_SCRATCH_DIR: scratch,
    TMPDIR: scratch,
    TEMP: scratch,
    TMP: scratch,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const child = spawn(command, argv, { env, cwd: scratch, stdio: ['ignore', 'pipe', 'pipe'] })
    const kill = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', kill, { once: true })
    child.once('spawn', () => {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW)
      } catch {
        // Not permitted here: it just runs at normal priority.
      }
    })
    let tail = ''
    const onText = (buf) => {
      const text = String(buf)
      tail = (tail + text).slice(-4000)
      const m = text.match(/(\d{1,3})%(?![\s\S]*\d%)/)
      if (m) onPercent?.(Math.min(100, Number(m[1])))
    }
    child.stdout.on('data', onText)
    child.stderr.on('data', onText)
    child.once('error', (err) => {
      signal?.removeEventListener('abort', kill)
      reject(new ToolError('tool_failed', `could not start: ${err.message}`))
    })
    child.once('close', (code, sig) => {
      signal?.removeEventListener('abort', kill)
      if (signal?.aborted) return reject(signal.reason)
      if (code === 0) return resolve()
      const lines = tail
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
        .split(/[\r\n]+/)
        .filter((l) => l.trim() && !/%\s*\|/.test(l))
      reject(
        new ToolError(
          'tool_failed',
          `${args[0]} stopped (${sig || `code ${code}`}): ${lines.slice(-6).join(' ').slice(0, 600)}`,
        ),
      )
    })
  })
}
