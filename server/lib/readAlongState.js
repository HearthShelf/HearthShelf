// What Read with audio remembers. Kept beside the timings (readalong/.state.json):
// it only matters together with them, so it is lost and rebuilt with them.

import { pluginState } from './pluginState.js'
import { readAlongDir } from './readAlongStore.js'

export const readAlongState = pluginState(readAlongDir)
