// What every plugin needs to use someone else's program: download pinned files,
// check them, and run the program without letting it get in the way of playback.
//
// A plugin's program is never part of HearthShelf. The server downloads it when an
// admin adds the plugin and runs it as a separate process, the way it runs ffmpeg.

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const DOWNLOAD_ATTEMPTS = 3
const DOWNLOAD_STALL_MS = 60 * 1000

export class ToolError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

export const dataDir = () => process.env.QG_DATA_DIR || '/app/data'
export const platformKey = () => `${process.platform}-${process.arch}`

const isMusl = () =>
  process.platform === 'linux' && !process.report?.getReport?.().header?.glibcVersionRuntime

// These programs need glibc, which Alpine (our image) does not have. The image
// carries a copy (see the Dockerfile) that only they are started with.
function glibcLoader() {
  const dir = process.env.HS_GLIBC_DIR || '/usr/local/lib/hearthshelf/glibc'
  const name = process.arch === 'arm64' ? 'ld-linux-aarch64.so.1' : 'ld-linux-x86-64.so.2'
  return { dir, loader: path.join(dir, name) }
}

/** Null when this machine can run a program built for `platforms`, else why not. */
export function unsupportedReason(platforms) {
  if (!platforms.includes(platformKey())) return 'platform'
  if (isMusl() && !fs.existsSync(glibcLoader().loader)) return 'image_outdated'
  return null
}

// --- pinned files -----------------------------------------------------------
//
// A file is { file, url, size, sha256, dest, executable? }. An archive (.tar.bz2, or a
// zip under any other name) has
// `unpack` instead of `dest`: { dir, members: [{ from, name, size, executable? }] },
// and only those members are kept.

const sizeOf = (file) => fs.statSync(file, { throwIfNoEntry: false })?.size
const hasFile = (f) =>
  f.unpack
    ? f.unpack.members.every((m) => sizeOf(path.join(f.unpack.dir, m.name)) === m.size)
    : sizeOf(f.dest) === f.size

export const haveFiles = (files) => files.length > 0 && files.every(hasFile)
export const totalSize = (files) => files.reduce((n, f) => n + f.size, 0)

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

async function unpack(archive, { url, unpack: { dir, members } }, signal) {
  const temp = `${archive}.d`
  await fsp.rm(temp, { recursive: true, force: true })
  await fsp.mkdir(temp, { recursive: true })
  const from = path.basename(archive)
  const to = path.basename(temp)
  const names = members.map((m) => m.from)
  try {
    await new Promise((resolve, reject) => {
      const [command, args] = url.endsWith('.tar.bz2')
        ? ['tar', ['-xjf', from, '-C', to, ...names]]
        : ['unzip', ['-q', '-o', from, ...names, '-d', to]]
      const child = spawn(command, args, {
        cwd: path.dirname(archive),
        stdio: ['ignore', 'ignore', 'pipe'],
        signal,
      })
      let said = ''
      child.stderr.on('data', (d) => (said = (said + d).slice(-500)))
      child.once('error', reject)
      child.once('close', (code) =>
        code === 0
          ? resolve()
          : reject(new ToolError('unpack', `Could not unpack: ${said.trim()}`)),
      )
    })
    await fsp.mkdir(dir, { recursive: true })
    for (const m of members) {
      const from = path.join(temp, m.from)
      if (sizeOf(from) !== m.size) throw new ToolError('unpack', `${m.name} did not unpack whole`)
      if (m.executable) await fsp.chmod(from, 0o755)
      await fsp.rename(from, path.join(dir, m.name))
    }
  } finally {
    await fsp.rm(temp, { recursive: true, force: true })
  }
}

async function fetchPinned(file, { signal, onProgress }) {
  const part = file.unpack ? path.join(file.unpack.dir, 'download.part') : `${file.dest}.part`
  await fsp.mkdir(path.dirname(part), { recursive: true })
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
      if (got !== file.size) throw new Error('the download was cut short')
      if ((await sha256Of(part, signal)) !== file.sha256) {
        throw new ToolError('checksum', `${file.file} is not the file HearthShelf expects`)
      }
      if (file.unpack) {
        await unpack(part, file, signal)
        await fsp.rm(part, { force: true })
        return
      }
      if (file.executable) await fsp.chmod(part, 0o755)
      await fsp.rename(part, file.dest)
      return
    } catch (err) {
      await fsp.rm(part, { force: true })
      if (signal?.aborted || err instanceof ToolError || err.code === 'ENOSPC') throw err
      lastError = err
    }
  }
  throw new ToolError(
    'download',
    `Could not download ${file.file}: ${lastError?.message ?? lastError}`,
  )
}

/** Download whatever is missing. `onProgress(doneBytes, totalBytes)`. */
export async function fetchFiles(files, { signal, onProgress = () => {} } = {}) {
  const total = totalSize(files)
  let before = 0
  for (const file of files) {
    if (!hasFile(file)) {
      await fetchPinned(file, { signal, onProgress: (n) => onProgress(before + n, total) })
    }
    before += file.size
    onProgress(before, total)
  }
}

// --- running ----------------------------------------------------------------

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}
const numberAfter = (text, name) => Number(text.match(new RegExp(`^${name}:?\\s+(\\d+)`, 'm'))?.[1])

/** Memory a program could use right now. Node's own figure counts cached files as
 *  used in a container with a limit, so a big download makes it look full. */
function freeMemory() {
  const host = numberAfter(readText('/proc/meminfo'), 'MemAvailable') * 1024
  if (!host) return process.availableMemory()
  const limit = Number(readText('/sys/fs/cgroup/memory.max'))
  if (!limit) return host // no limit ("max"), or an older kernel that does not say here
  const used = Number(readText('/sys/fs/cgroup/memory.current'))
  const cached = numberAfter(readText('/sys/fs/cgroup/memory.stat'), 'file') || 0
  return Math.min(host, limit - used + cached)
}

/** The numbers of the processor cores this server may use. */
export function allowedCores(list = readText('/proc/self/status')) {
  const ranges = list.match(/^Cpus_allowed_list:\s*(\S+)/m)?.[1] ?? '0'
  return ranges.split(',').flatMap((r) => {
    const [from, to = from] = r.split('-').map(Number)
    return Array.from({ length: to - from + 1 }, (_, i) => from + i)
  })
}

/** All the memory this server may use, busy or not. */
export const totalMemory = () =>
  Math.min(os.totalmem(), Number(readText('/sys/fs/cgroup/memory.max')) || Infinity)

/** How to start a program that needs glibc: directly, or with the copy we carry. */
export function programCommand(exe, args, libs = []) {
  if (!isMusl()) return { command: exe, args }
  const { dir, loader } = glibcLoader()
  return { command: loader, args: ['--library-path', [dir, ...libs].join(':'), exe, ...args] }
}

/**
 * Run a downloaded program once. It gets a bare environment (none of the server's
 * keys) and the lowest CPU priority, so playback and browsing always come first.
 * `needsBytes` is the memory it uses: without that much free it is not started.
 * `processor` ('quarter', 'half' or 'all') is how many cores it may touch, for a
 * program that takes all it finds.
 * `libs` is the folders of libraries it came with; `onOutput` receives stdout,
 * `onText` everything it says.
 */
export function runProgram(
  exe,
  args,
  { home, scratch, needsBytes, env = {}, libs = [], processor = 'all', signal, onOutput, onText },
) {
  const free = freeMemory()
  if (free < needsBytes) {
    const gb = (n) => (n / 1e9).toFixed(1)
    return Promise.reject(
      new ToolError(
        'memory',
        `This server is short of memory: ${gb(needsBytes)} GB is needed and ${gb(free)} GB is free`,
      ),
    )
  }
  let { command, args: argv } = programCommand(exe, args, libs)
  if (processor !== 'all' && process.platform === 'linux') {
    const cores = allowedCores()
    const some = Math.max(1, Math.floor(cores.length / (processor === 'half' ? 2 : 4)))
    argv = ['-c', cores.slice(0, some).join(','), command, ...argv]
    command = 'taskset'
  }
  const ffmpeg = process.env.HS_FFMPEG_PATH
  const fullEnv = {
    PATH: [ffmpeg && path.isAbsolute(ffmpeg) ? path.dirname(ffmpeg) : '', process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter),
    HOME: home,
    USERPROFILE: home,
    TMPDIR: scratch,
    TEMP: scratch,
    TMP: scratch,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    ...(libs.length && !isMusl() ? { LD_LIBRARY_PATH: libs.join(path.delimiter) } : {}),
    ...env,
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const child = spawn(command, argv, {
      env: fullEnv,
      cwd: scratch,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const kill = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', kill, { once: true })
    child.once('spawn', () => {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_LOW)
      } catch {
        // Not permitted here: it just runs at normal priority.
      }
      // Should the server run out of memory all the same, Linux stops this first
      // and not something else running on it.
      if (process.platform === 'linux') {
        fs.writeFile(`/proc/${child.pid}/oom_score_adj`, '1000', () => {})
      }
    })
    let tail = ''
    const heard = (buf) => {
      const text = String(buf)
      tail = (tail + text).slice(-4000)
      onText?.(text)
    }
    child.stdout.on('data', (buf) => {
      onOutput?.(buf)
      heard(buf)
    })
    child.stderr.on('data', heard)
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
      const err = new ToolError(
        'tool_failed',
        `stopped (${sig || `code ${code}`}): ${lines.slice(-6).join(' ').slice(0, 600)}`,
      )
      // It broke by itself. Not SIGKILL: that is what running out of memory looks like.
      err.crashed = ['SIGSEGV', 'SIGBUS', 'SIGABRT'].includes(sig)
      reject(err)
    })
  })
}
