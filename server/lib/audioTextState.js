// What Audio to text remembers (audiotext/.state.json): whether it has been added,
// the books an admin asked for, and how each one went. The ebooks themselves live
// in the library.

import path from 'node:path'
import { pluginState } from './pluginState.js'
import { dataDir } from './pluginTool.js'

export const audioTextState = pluginState(() => path.join(dataDir(), 'audiotext'))
