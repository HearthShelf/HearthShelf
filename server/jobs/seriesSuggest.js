// The series-suggestion job: offers to follow a series once a reader has
// finished several books in it. Daily, and at most one new suggestion per reader
// per run - see sendSeriesSuggestions() in lib/seriesSuggestions.js.

import { absDbAvailable } from '../lib/absdb.js'
import { getServerId } from '../db.js'
import { sendSeriesSuggestions } from '../lib/seriesSuggestions.js'

export async function runSeriesSuggest(logger, signal) {
  if (!(await absDbAvailable())) {
    logger.warn(
      'ABS database not available (HS_ABS_DB_PATH) - cannot read finished books. Skipping.',
    )
    return 'Skipped: ABS database not mounted'
  }
  const serverId = await getServerId()
  const sent = await sendSeriesSuggestions(serverId, { signal, logger })
  return `${sent} series suggestion${sent === 1 ? '' : 's'} sent`
}
