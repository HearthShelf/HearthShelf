// The program that writes out what is said in an audiobook for Audio to text.
//
// It is `sherpa-onnx-offline-parallel` from the sherpa-onnx project (Apache-2.0,
// https://github.com/k2-fsa/sherpa-onnx) with NVIDIA's Parakeet speech model
// (CC-BY 4.0). Both are downloaded when an admin adds the plugin, into
// QG_DATA_DIR/audiotext-tool. The versions and checksums are pinned: to move to
// a newer one, change them together.

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { AUDIO_TEXT_MOST_AT_ONCE } from '@hearthshelf/core'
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
const modelFile = (name) => path.join(toolDir(), 'model', name)

function wantedFiles() {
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

export const downloadSize = () => totalSize(wantedFiles())
export const unsupportedReason = () => whyUnsupported(Object.keys(BINARIES))
export const isInstalled = () => haveFiles(wantedFiles())

/** Download whatever is missing. `onProgress(doneBytes, totalBytes)`. */
export async function installTool({ signal, onProgress } = {}) {
  const why = unsupportedReason()
  if (why) throw new ToolError(why, `Audio to text cannot run on this server (${why})`)
  await fetchFiles(wantedFiles(), { signal, onProgress })
  const keep = path.basename(programDir())
  for (const name of await fsp.readdir(toolDir())) {
    if (name.startsWith('sherpa-onnx-') && name !== keep) {
      await fsp.rm(path.join(toolDir(), name), { recursive: true, force: true })
    }
  }
}

export const removeTool = () => fsp.rm(toolDir(), { recursive: true, force: true })

const MEMORY_BYTES = 1.6e9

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

/** Write out each WAV file. `onResult(i, { tokens, timestamps })` is called for each,
 *  in the order given, as soon as it is done. `share` is how many of these are
 *  running at once. */
export async function transcribe(wavs, { scratch, signal, share = 1, onResult }) {
  const exe = path.join(programDir(), path.basename(BINARIES[platformKey()].exe.from))
  // Half the threads: the other half of each core adds little and is left for playback.
  const threads = Math.max(1, Math.min(8, Math.floor(os.availableParallelism() / 2 / share)))
  let done = 0
  let rest = ''
  const utf8 = new StringDecoder('utf8')
  await runProgram(
    exe,
    [
      `--encoder=${modelFile('encoder.int8.onnx')}`,
      `--decoder=${modelFile('decoder.int8.onnx')}`,
      `--joiner=${modelFile('joiner.int8.onnx')}`,
      `--tokens=${modelFile('tokens.txt')}`,
      '--model-type=nemo_transducer',
      // One piece in memory at a time. The plain sherpa-onnx-offline takes every file
      // at once, about 270 MB each.
      '--nj=1',
      '--batch-size=1',
      `--num-threads=${threads}`,
      ...wavs,
    ],
    {
      home: scratch,
      needsBytes: MEMORY_BYTES,
      scratch,
      signal,
      libs: programDir(),
      onOutput: (buf) => {
        const lines = (rest + utf8.write(buf)).split('\n')
        rest = lines.pop()
        for (const line of lines) if (line.startsWith('{')) onResult(done++, JSON.parse(line))
      },
    },
  )
  if (done !== wavs.length) {
    throw new ToolError('tool_failed', `wrote out ${done} of ${wavs.length} pieces`)
  }
}
