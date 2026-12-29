// The program that matches an ebook to its audiobook for Read with audio.
//
// It is `estie`, the command-line aligner from the Storyteller project (GPL-3.0,
// https://gitlab.com/storyteller-platform/storyteller). HearthShelf does not
// contain it: when an admin adds Read with audio, the server downloads a pinned
// build from that project, plus a speech model, and runs it as a separate
// program, the way it runs ffmpeg. Everything lives under QG_DATA_DIR/readalong-tool and
// deleting that folder removes it.
//
// The version, sizes and checksums below are pinned: a file that differs in any
// way is refused. To move to a newer build, change them together.

import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  dataDir,
  fetchFiles,
  haveFiles,
  platformKey,
  runProgram,
  ToolError,
  totalSize,
  unsupportedReason as whyUnsupported,
} from './pluginTool.js'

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

export const toolDir = () => path.join(dataDir(), 'readalong-tool')
const homeDir = () => path.join(toolDir(), 'home')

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

export const downloadSize = () => totalSize(wantedFiles())
export const unsupportedReason = () => whyUnsupported(Object.keys(BINARIES))
export const isInstalled = () => haveFiles(wantedFiles())

/** Download whatever is missing. `onProgress(doneBytes, totalBytes)`. */
export async function installTool({ signal, onProgress = () => {} } = {}) {
  const why = unsupportedReason()
  if (why) throw new ToolError(why, `Read with audio cannot run on this server (${why})`)
  for (const model of MODELS) {
    const at = (name) => path.join(modelDir(model), name)
    await fsp.mkdir(modelDir(model), { recursive: true })
    await fsp.writeFile(at('config.json'), JSON.stringify(model.config))
    await fsp.writeFile(at('vocab.txt'), model.vocabulary.map((t, i) => `${t} ${i}\n`).join(''))
    // The program only checks that this exists before using model.onnx, and would
    // otherwise replace the whole model with a download of its own.
    await fsp.writeFile(at('model.safetensors'), '')
  }
  await fetchFiles(wantedFiles(), { signal, onProgress })
  // Builds left behind by an earlier pinned version.
  const keep = path.basename(wantedFiles()[0].dest)
  for (const name of await fsp.readdir(toolDir())) {
    if (name.startsWith('estie-') && name !== keep) {
      await fsp.rm(path.join(toolDir(), name), { force: true })
    }
  }
}

export const removeTool = () => fsp.rm(toolDir(), { recursive: true, force: true })

/** Run the program once. `onPercent` receives its progress, 0 to 100. */
export const runTool = (args, { scratch, signal, processor, onPercent } = {}) =>
  runProgram(wantedFiles()[0].dest, args, {
    home: homeDir(),
    scratch,
    needsBytes: 1.2e9,
    signal,
    processor,
    env: {
      XDG_DATA_HOME: path.join(homeDir(), 'data'),
      STORYTELLER_SCRATCH_DIR: scratch,
    },
    onText: (text) => {
      const m = text.match(/(\d{1,3})%(?![\s\S]*\d%)/)
      if (m) onPercent?.(Math.min(100, Number(m[1])))
    },
  })
