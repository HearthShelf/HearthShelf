import style from './review.css?raw'
import script from './reader.js?raw'
import type { ReviewYear } from './model'
import { wordmarkFontFace } from './wordmarkFont'

// Offline document shared by the mobile WebView and the sandboxed web frame.
// Only presentation data crosses the boundary. Never include a token or cover URL.
export function reviewDocument(years: ReviewYear[], hearth: string, mobile: boolean) {
  const payload = JSON.stringify(
    years.map(({ covers, ...year }) => ({
      ...year,
      covers: Object.fromEntries(Object.keys(covers).map((k) => [k, true])),
    })),
  ).replaceAll('<', '\\u003c')
  const image = JSON.stringify(hearth).replaceAll('<', '\\u003c')
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'"><style>' +
    wordmarkFontFace +
    style +
    '</style><body class="' +
    (mobile ? 'mobile' : 'desktop') +
    '"><script>const payload=' +
    payload +
    ',hearthImage=' +
    image +
    ';' +
    script +
    '</script></body></html>'
  )
}
