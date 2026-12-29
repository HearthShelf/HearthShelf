// Audio to text on an NVIDIA graphics card: whether there is one that can be used, and
// what it needs. Everything here is downloaded only when it will be used, because it
// is about four times the size of what the processor needs: the same speech program
// built for CUDA, NVIDIA's libraries (from NVIDIA's own packages on PyPI, under its
// license), and the speech model in the form graphics cards are good at.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { platformKey, programCommand, unsupportedReason } from './pluginTool.js'

const NEEDS_MIB = 2600
const SMALLEST_MIB = 3500
const OLDEST_DRIVER = 525 // the first for CUDA 12
const LOOK_EVERY_MS = 15 * 1000
const FAILED_FOR_MS = 60 * 60 * 1000

const PYPI = 'https://files.pythonhosted.org/packages'
const MODEL_URL =
  'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-fp16/resolve/a6cc4e24ed264a93a17575dad416dacc4238497a'

const NVIDIA = [
  {
    file: 'nvidia_cublas_cu12-12.9.2.10',
    url: `${PYPI}/cb/c0/0a517bfe63ccd3b92eb254d264e28fca3c7cab75d07daea315250fb1bf73/nvidia_cublas_cu12-12.9.2.10-py3-none-manylinux_2_27_x86_64.whl`,
    size: 581240110,
    sha256: 'e4f53a8ca8c5d6e8c492d0d0a3d565ecb59a751b19cfdaa4f6da0ab2104c1702',
    from: 'nvidia/cublas/lib',
    libs: { 'libcublas.so.12': 105140976, 'libcublasLt.so.12': 749210000 },
  },
  {
    file: 'nvidia_cudnn_cu12-9.10.2.21',
    url: `${PYPI}/ba/51/e123d997aa098c61d029f76663dedbfb9bc8dcf8c60cbd6adbe42f76d049/nvidia_cudnn_cu12-9.10.2.21-py3-none-manylinux_2_27_x86_64.whl`,
    size: 706758467,
    sha256: '949452be657fa16687d0930933f032835951ef0892b37d2d53824d1a84dc97a8',
    from: 'nvidia/cudnn/lib',
    libs: {
      'libcudnn.so.9': 125136,
      'libcudnn_adv.so.9': 285226600,
      'libcudnn_cnn.so.9': 6301096,
      'libcudnn_engines_precompiled.so.9': 547383096,
      'libcudnn_engines_runtime_compiled.so.9': 23094328,
      'libcudnn_graph.so.9': 4439912,
      'libcudnn_heuristic.so.9': 58726712,
      'libcudnn_ops.so.9': 127936080,
    },
  },
  {
    file: 'nvidia_curand_cu12-10.3.10.19',
    url: `${PYPI}/31/44/193a0e171750ca9f8320626e8a1f2381e4077a65e69e2fb9708bd479e34a/nvidia_curand_cu12-10.3.10.19-py3-none-manylinux_2_27_x86_64.whl`,
    size: 68295626,
    sha256: '49b274db4780d421bd2ccd362e1415c13887c53c214f0d4b761752b8f9f6aa1e',
    from: 'nvidia/curand/lib',
    libs: { 'libcurand.so.10': 166965432 },
  },
  {
    file: 'nvidia_cuda_runtime_cu12-12.9.79',
    url: `${PYPI}/bc/46/a92db19b8309581092a3add7e6fceb4c301a3fd233969856a8cbf042cd3c/nvidia_cuda_runtime_cu12-12.9.79-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl`,
    size: 3493179,
    sha256: '25bba2dfb01d48a9b59ca474a1ac43c6ebf7011f1b0b8cc44f54eb6ac48a96c3',
    from: 'nvidia/cuda_runtime/lib',
    libs: { 'libcudart.so.12': 741088 },
  },
]

const MODEL_FILES = [
  {
    file: 'encoder.fp16.onnx',
    size: 1239245548,
    sha256: 'bb1cc16e8223472b36bd637e2f77725d62b9895eaf609fec6cc91183e2753e38',
  },
  {
    file: 'decoder.fp16.onnx',
    size: 14446596,
    sha256: '45b04b71eb29dddeeb560e13a515291615bc541f8f5e9e336004956c0ce1a538',
  },
  {
    file: 'joiner.fp16.onnx',
    size: 3456459,
    sha256: '5d9d840eff9a3f3724ebce6d84c52038ee4664a08955c5a69d277f2d9733f9b1',
  },
  {
    file: 'tokens.txt',
    size: 9384,
    sha256: 'ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d',
  },
]

const PROGRAM = 'sherpa-onnx-offline-parallel'

/** What to download into `dir`, for version `version` of the program at `release`. */
export function cardFiles(dir, version, release) {
  const folder = `sherpa-onnx-v${version}-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-linux-x64-gpu`
  const member = (from, size, executable = false) => ({
    from: `${folder}/${from}`,
    name: path.basename(from),
    size,
    executable,
  })
  return [
    {
      file: `${folder}.tar.bz2`,
      url: `${release}/${folder}.tar.bz2`,
      size: 410709961,
      sha256: '2667bc0a9994d4cf07d3f212bf968a5bef7e4a2a989a80e689d345a9defd1cb1',
      unpack: {
        dir,
        members: [
          member(`bin/${PROGRAM}`, 5339080, true),
          member('lib/libonnxruntime.so', 27691993),
          member('lib/libonnxruntime_providers_shared.so', 14632),
          member('lib/libonnxruntime_providers_cuda.so', 621463336),
        ],
      },
    },
    ...NVIDIA.map(({ libs, from, ...archive }) => ({
      ...archive,
      unpack: {
        dir,
        members: Object.entries(libs).map(([name, size]) => ({
          from: `${from}/${name}`,
          name,
          size,
        })),
      },
    })),
    ...MODEL_FILES.map((f) => ({
      ...f,
      url: `${MODEL_URL}/${f.file}`,
      dest: path.join(dir, f.file),
    })),
  ]
}

/** How to start the program once `cardFiles` are in `dir`. */
export const cardProgram = (dir) => ({
  exe: path.join(dir, PROGRAM),
  libs: [dir, driverDir()].filter(Boolean),
  model: (part) => path.join(dir, `${part}.fp16.onnx`),
  tokens: path.join(dir, 'tokens.txt'),
})

// --- the card -----------------------------------------------------------------

// Where Docker puts the driver's libraries: the same place they have on the host.
const DRIVER_DIRS = [
  '/usr/lib64',
  '/usr/lib/x86_64-linux-gnu',
  '/usr/lib/wsl/lib',
  '/usr/local/nvidia/lib64',
  '/usr/lib',
]
const driverDir = () => DRIVER_DIRS.find((d) => fs.existsSync(path.join(d, 'libcuda.so.1')))

/** What nvidia-smi printed, as { name, total, free, driver } (memory in MiB). With
 *  several cards, the first: that is the one the program uses. */
export function readCard(text) {
  const [name, total, free, driver] = text
    .split('\n')[0]
    .split(',')
    .map((s) => s.trim())
  return Number(total) && driver
    ? { name, total: Number(total), free: Number(free), driver: parseInt(driver, 10) }
    : null
}

/** Why a card cannot be used now, or null. `inUse` is when we are what fills it. */
export function cardProblem(card, { failed = false, inUse = false } = {}) {
  if (card.driver < OLDEST_DRIVER) return 'driver'
  if (card.total < SMALLEST_MIB) return 'too_small'
  if (failed) return 'failed'
  return !inUse && card.free < NEEDS_MIB ? 'busy' : null
}

function askDriver() {
  const smi = '/usr/bin/nvidia-smi'
  if (platformKey() !== 'linux-x64' || unsupportedReason(['linux-x64'])) return null
  if (!driverDir() || !fs.existsSync(smi)) return null
  const { command, args } = programCommand(
    smi,
    ['--query-gpu=name,memory.total,memory.free,driver_version', '--format=csv,noheader,nounits'],
    [driverDir()],
  )
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10000 }, (err, out) => resolve(err ? null : readCard(out)))
  })
}

let looked = { at: 0, card: null, inUse: false }
let failedAt = 0

/** The card did not do what it should. Leave it alone for an hour. */
export const cardFailed = () => (failedAt = Date.now())
/** Someone changed the setting: give it another chance. */
export const forgetCardFailure = () => (failedAt = 0)

/** The graphics card as the apps show it ({ name, problem }), or null without one. */
export async function graphicsCard(inUse = false) {
  // What was free while we were using it says nothing about now.
  if (Date.now() - looked.at > LOOK_EVERY_MS || (looked.inUse && !inUse)) {
    looked = { at: Date.now(), card: await askDriver(), inUse }
  }
  const { card } = looked
  if (!card) return null
  const failed = Date.now() - failedAt < FAILED_FOR_MS
  return { name: card.name, problem: cardProblem(card, { failed, inUse }) }
}

/** What does the work: 'cpu' or 'gpu'. An admin who picked the card gets the card, even
 *  when that means waiting for it. */
export function chooseDevice(setting, card) {
  if (setting !== 'auto') return setting
  return card && !card.problem ? 'gpu' : 'cpu'
}
