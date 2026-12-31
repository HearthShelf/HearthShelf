// The program that writes out what is said in an audiobook for Audio to text.
//
// It is `sherpa-onnx-offline-parallel` from the sherpa-onnx project (Apache-2.0,
// https://github.com/k2-fsa/sherpa-onnx) with NVIDIA's Parakeet speech model
// (CC-BY 4.0). Both are downloaded when an admin adds the plugin, into
// QG_DATA_DIR/audiotext-tool. The versions and checksums are pinned: to move to
// a newer one, change them together. With a graphics card, other builds of both are
// used (audioTextCard.js). `device` is 'cpu' or 'gpu' everywhere here.

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { AUDIO_TEXT_MOST_AT_ONCE } from '@hearthshelf/core'
import { cardFiles, cardProgram } from './audioTextCard.js'
import { ensureSpace } from './pluginBooks.js'
import {
  dataDir,
  fetchFiles,
  haveFiles,
  platformKey,
  runProgram,
  ToolError,
  totalMemory,
  totalSize,
  unsupportedReason as whyUnsupported,
} from './pluginTool.js'

export const TOOL_VERSION = '2.0.4'
const RELEASE = `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${TOOL_VERSION}`

const BINARIES = {
  'linux-x64': {
    folder: `sherpa-onnx-v${TOOL_VERSION}-linux-x64-shared-no-tts`,
    size: 41877951,
    sha256: 'cfcec5d93bf52bd3d4653fe766a6cf6018ca2986563a4245617b9353c1eb1327',
    exe: { from: 'bin/sherpa-onnx-offline-parallel', size: 5330776 },
    lib: { from: 'lib/libonnxruntime.so', size: 27026609 },
  },
  'linux-arm64': {
    folder: `sherpa-onnx-v${TOOL_VERSION}-linux-aarch64-shared-cpu`,
    size: 43867763,
    sha256: 'e17a7c8a8871863f7d6ea5521d33b1ac9700dbf5ee131772834fbe17a1eced4e',
    exe: { from: 'bin/sherpa-onnx-offline-parallel', size: 3544816 },
    lib: { from: 'lib/libonnxruntime.so', size: 34606912 },
  },
  // For running the server outside Docker while developing.
  'win32-x64': {
    folder: `sherpa-onnx-v${TOOL_VERSION}-win-x64-shared-MT-Release-no-tts`,
    size: 32427158,
    sha256: '156c0bc9d11c2e487988af145b1884e52b407930e4fbe5f0ff16fb65c7a639a8',
    exe: { from: 'bin/sherpa-onnx-offline-parallel.exe', size: 3930624 },
    lib: { from: 'lib/onnxruntime.dll', size: 17799168 },
  },
}

const MODEL = {
  credit: { name: 'Parakeet TDT 0.6B v2', by: 'NVIDIA', license: 'CC-BY 4.0', changed: false },
  speaks: /^en(g|glish)?([-_ (]|$)/i,
  url: 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/c71fb9dd741f3f98f5149db796c59affd29341f3',
  files: [
    {
      file: 'encoder.int8.onnx',
      size: 652282309,
      sha256: '928beda4b0aeebed5f577a60d7047a798228073fc3d32782ed3e7526f5760353',
    },
    {
      file: 'decoder.int8.onnx',
      size: 7257753,
      sha256: '4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41',
    },
    {
      file: 'joiner.int8.onnx',
      size: 1739080,
      sha256: '77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428',
    },
    {
      file: 'tokens.txt',
      size: 9384,
      sha256: 'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d',
    },
  ],
}

export const modelCredits = () => [MODEL.credit]
export const understands = (language) => MODEL.speaks.test(language.trim())

export const toolDir = () => path.join(dataDir(), 'audiotext-tool')
const programDir = () => path.join(toolDir(), `sherpa-onnx-${TOOL_VERSION}`)
const cardDir = () => path.join(toolDir(), `card-${TOOL_VERSION}`)
const modelFile = (name) => path.join(toolDir(), 'model', name)

function wantedFiles(device) {
  if (device === 'gpu') return cardFiles(cardDir(), TOOL_VERSION, RELEASE)
  const bin = BINARIES[platformKey()]
  if (!bin) return []
  const member = ({ from, size }, executable) => ({
    from: `${bin.folder}/${from}`,
    name: path.basename(from),
    size,
    executable,
  })
  return [
    {
      file: `${bin.folder}.tar.bz2`,
      url: `${RELEASE}/${bin.folder}.tar.bz2`,
      size: bin.size,
      sha256: bin.sha256,
      unpack: { dir: programDir(), members: [member(bin.exe, true), member(bin.lib, false)] },
    },
    ...MODEL.files.map((f) => ({ ...f, url: `${MODEL.url}/${f.file}`, dest: modelFile(f.file) })),
  ]
}

export const downloadSize = (device) => totalSize(wantedFiles(device))
export const unsupportedReason = () => whyUnsupported(Object.keys(BINARIES))
export const isInstalled = (device) => haveFiles(wantedFiles(device))

/** Download whatever is missing. `onProgress(doneBytes, totalBytes)`. */
export async function installTool(device, { signal, onProgress } = {}) {
  const why = unsupportedReason()
  if (why) throw new ToolError(why, `Audio to text cannot run on this server (${why})`)
  await fsp.mkdir(toolDir(), { recursive: true })
  // Unpacked, the libraries are nearly twice the size, and the largest archive is there too.
  if (device === 'gpu') await ensureSpace(toolDir(), 6e9)
  await fetchFiles(wantedFiles(device), { signal, onProgress })
  const keep = [programDir(), cardDir()].map((d) => path.basename(d))
  for (const name of await fsp.readdir(toolDir())) {
    if (/^(sherpa-onnx|card)-/.test(name) && !keep.includes(name)) {
      await fsp.rm(path.join(toolDir(), name), { recursive: true, force: true })
    }
  }
}

export const removeTool = () => fsp.rm(toolDir(), { recursive: true, force: true })

const MEMORY_BYTES = 1.6e9
const CARD_MEMORY_BYTES = 2.8e9 // of the server's own, not the card's

/** How many books this server can do at once: each needs its own copy of the model
 *  in memory and a few processor cores, and half of both stays free. */
export const maxAtOnce = () =>
  Math.max(
    1,
    Math.min(
      AUDIO_TEXT_MOST_AT_ONCE,
      Math.floor(totalMemory() / 2 / MEMORY_BYTES),
      Math.floor(os.availableParallelism() / 4),
    ),
  )

/** One line of the program's output as { tokens, timestamps }. */
export function readResult(line) {
  // How sure it was, which we do not use, can hold "nan", which is not JSON.
  const { tokens, timestamps } = JSON.parse(line.replace(/"ys_log_probs":\s*\[[^\]]*\]/, '"_":0'))
  const known = tokens.map((_, i) => i).filter((i) => tokens[i] !== '<unk>')
  return { tokens: known.map((i) => tokens[i]), timestamps: known.map((i) => timestamps[i]) }
}

const processorProgram = () => ({
  exe: path.join(programDir(), path.basename(BINARIES[platformKey()].exe.from)),
  libs: [programDir()],
  model: (part) => modelFile(`${part}.int8.onnx`),
  tokens: modelFile('tokens.txt'),
})

// NVIDIA's driver sometimes reads a little past the end of what it is given. That is
// harmless until the end is also the edge of the program's memory, where it crashes:
// about once in 20 minutes with the layout Linux picks by itself. One stretch of
// memory with 64 MB to spare after it keeps everything away from the edge. Blocks of
// 32 MB and up stay apart, so what loading the model took is given back.
const CARD_ENV = {
  GLIBC_TUNABLES: [
    'glibc.malloc.arena_max=1',
    `glibc.malloc.top_pad=${64 * 2 ** 20}`,
    `glibc.malloc.trim_threshold=${256 * 2 ** 20}`,
    `glibc.malloc.mmap_threshold=${32 * 2 ** 20}`,
  ].join(':'),
}

/** Write out each WAV file. `onResult(i, { tokens, timestamps })` is called for each,
 *  in the order given, as soon as it is done. `share` is how many of these are
 *  running at once. Whatever goes wrong on a graphics card is a ToolError 'card'. */
export const transcribe = (wavs, options) => carryOn(runOnce, wavs, options)

/** Run `once` over `wavs`. When the program crashes part of the way, start it again
 *  with the ones that are left; a crash without a single result is a real failure. */
export async function carryOn(once, wavs, { onResult, onRestart, ...options }) {
  let done = 0
  for (;;) {
    const from = done
    try {
      return await once(wavs.slice(from), {
        ...options,
        onResult: (i, result) => {
          done = from + i + 1
          onResult(from + i, result)
        },
      })
    } catch (err) {
      if (!err.crashed || done === from || options.signal?.aborted) throw err
      if (done === wavs.length) return
      onRestart?.(err)
    }
  }
}

async function runOnce(wavs, { device, scratch, signal, share = 1, onResult }) {
  const card = device === 'gpu'
  const { exe, libs, model, tokens } = card ? cardProgram(cardDir()) : processorProgram()
  // Half the threads: the other half of each core adds little and is left for playback.
  const threads = Math.max(1, Math.min(8, Math.floor(os.availableParallelism() / 2 / share)))
  let done = 0
  let rest = ''
  const utf8 = new StringDecoder('utf8')
  // Without a working card the program carries on with the processor, and a model that
  // is far too slow there.
  const gaveUp = new AbortController()
  let said = ''
  const run = runProgram(
    exe,
    [
      `--provider=${card ? 'cuda' : 'cpu'}`,
      `--encoder=${model('encoder')}`,
      `--decoder=${model('decoder')}`,
      `--joiner=${model('joiner')}`,
      `--tokens=${tokens}`,
      '--model-type=nemo_transducer',
      // One piece in memory at a time. The plain sherpa-onnx-offline takes every file
      // at once, about 270 MB each.
      '--nj=1',
      '--batch-size=1',
      `--num-threads=${card ? 2 : threads}`,
      ...wavs,
    ],
    {
      home: scratch,
      needsBytes: card ? CARD_MEMORY_BYTES : MEMORY_BYTES,
      scratch,
      signal: signal ? AbortSignal.any([signal, gaveUp.signal]) : gaveUp.signal,
      libs,
      env: card ? CARD_ENV : {},
      onText: (text) => {
        if (!card || done) return
        said = (said + text).slice(-3000)
        const why = said.match(/Failed to enable CUDA: ([^\n]*)/)?.[1]
        if (/fallback to cpu/i.test(said)) gaveUp.abort(new Error(why ?? 'CUDA is not available'))
      },
      onOutput: (buf) => {
        const lines = (rest + utf8.write(buf)).split('\n')
        rest = lines.pop()
        for (const line of lines) if (line.startsWith('{')) onResult(done++, readResult(line))
      },
    },
  )
  try {
    await run
    if (done !== wavs.length) {
      throw new ToolError('tool_failed', `wrote out ${done} of ${wavs.length} pieces`)
    }
  } catch (err) {
    if (!card || signal?.aborted) throw err
    const failure = new ToolError('card', `The graphics card could not do it: ${err.message}`)
    failure.crashed = err.crashed
    throw failure
  }
}
