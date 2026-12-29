// What Read with audio remembers. Kept beside the timings (readalong/.state.json):
// it only matters together with them, so it is lost and rebuilt with them.

import { applyReadAlongSettings, READ_ALONG_DEFAULTS } from '@hearthshelf/core'
import { pluginSettings, pluginState } from './pluginState.js'
import { readAlongDir } from './readAlongStore.js'

export const readAlongState = pluginState(readAlongDir)
export const readAlongSettings = pluginSettings(
  readAlongState,
  READ_ALONG_DEFAULTS,
  applyReadAlongSettings,
)
