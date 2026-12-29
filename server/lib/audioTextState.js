// What Audio to text remembers (audiotext/.state.json): whether it has been added,
// its settings, the books an admin asked for, and how each one went. The ebooks
// themselves live in the library.
//
// `data` holds: settings (see HSAudioTextSettings in core), futureSince (when "new
// books" was turned on), convertAllAt (when Convert all was pressed, null when it is
// done or stopped) and speed (hours of audio done per hour of work).

import path from 'node:path'
import { applyAudioTextSettings, AUDIO_TEXT_DEFAULTS } from '@hearthshelf/core'
import { pluginSettings, pluginState } from './pluginState.js'
import { dataDir } from './pluginTool.js'

export const audioTextState = pluginState(() => path.join(dataDir(), 'audiotext'))

const settings = pluginSettings(audioTextState, AUDIO_TEXT_DEFAULTS, applyAudioTextSettings)
export const settingsOf = settings.of

export async function changeSettings(patch, now) {
  const { before, settings: after } = await settings.change(patch, now)
  // Every book is wanted anyway, and turning that off again means stop.
  if (after.all !== before.all) await stopConvertAll()
}

/** Convert every book there is now, once. */
export const convertAll = (now = Date.now()) => audioTextState.setData({ convertAllAt: now })
export const stopConvertAll = () => audioTextState.setData({ convertAllAt: null })
