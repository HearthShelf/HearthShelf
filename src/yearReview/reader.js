const art = (id, kind = 0) => {
  let seed = 345 + kind,
    rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const [sky, light, mid, far, near, ink] = [
    ['#122238', '#ffce78', '#ec955d', '#9c6870', '#284861', '#0a1826'],
    ['#521f30', '#ffe495', '#ff984c', '#b34b35', '#732539', '#301627'],
    ['#28194b', '#ffe5be', '#f890ae', '#9656ac', '#532e80', '#181438'],
    ['#08383a', '#ffdf95', '#89dcad', '#378b82', '#156361', '#06232b'],
    ['#331e49', '#fff2be', '#ffa98b', '#bc6275', '#643255', '#23182f'],
    ['#132754', '#ffdf90', '#71bbef', '#4269ad', '#213d76', '#101a37'],
    ['#452433', '#ffda8a', '#e78c51', '#ba5546', '#582638', '#241b2c'],
  ][kind]
  const url = (n) => 'url(#' + id + n + ')',
    path = (d, f, s = 'none', w = 1) =>
      '<path d="' + d + '" fill="' + f + '" stroke="' + s + '" stroke-width="' + w + '"/>',
    circle = (x, y, r, c) =>
      '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>'
  let out =
    '<svg class="art" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 520" preserveAspectRatio="none"><defs>'
  for (let [key, colors] of Object.entries({
    s: [sky, sky, far, mid, light],
    g: [light, mid + '99', mid + '00'],
    b: ['#fffad8', '#ffdb87', '#ce6838'],
    m: [far, near],
    l: [near, ink],
  })) {
    let tag = key == 'g' ? 'radialGradient' : 'linearGradient'
    out +=
      '<' +
      tag +
      ' id="' +
      id +
      key +
      '" ' +
      (key == 'g' ? '' : 'x2="0" y2="1"') +
      '>' +
      colors
        .map((c, i) => '<stop offset="' + i / (colors.length - 1) + '" stop-color="' + c + '"/>')
        .join('') +
      '</' +
      tag +
      '>'
  }
  out +=
    '<g id="' +
    id +
    'pine">' +
    path(
      'M-1 0L0 -100L1 0Z' +
        Array.from(
          { length: 17 },
          (_, i) =>
            'M0 ' +
            (-100 + i * 4.8) +
            'l-' +
            (3 + i * 0.95) +
            ' ' +
            (10 + i * 0.43) +
            ' 6 -3 -3 4 ' +
            i * 0.95 +
            ' -3 ' +
            (3 + i * 0.95) +
            ' 3 -4 -5 4 4Z',
        ).join(''),
      'currentColor',
    ) +
    '</g></defs>'
  let y = kind ? 413 : 150,
    x = kind ? 400 : 426
  out +=
    '<rect width="800" height="520" fill="' + url('s') + '"/>' + circle(x, y + 60, 280, url('g'))
  for (let i = 0; i < 235; i++) {
    let a = rand() * 800,
      b = kind ? 200 + rand() * 160 : rand() * 300,
      r = rand() ** 4 * 1.7 + 0.3
    out +=
      i % 13
        ? circle(a, b, r, '#ffebc5ab')
        : path('M' + a + ' ' + b + 'q6 -1 6 -10q0 9 6 10q-6 0 -6 10q0 -10 -6 -10', light)
  }
  out += '<g class="orb">' + circle(x, y, kind ? 51 : 75, '#fff1b1')
  for (let r of [86, 92, 130, 181])
    out +=
      '<circle cx="' +
      x +
      '" cy="' +
      y +
      '" r="' +
      r +
      '" stroke="#ffde9680" stroke-width=".8" fill="none"/>'
  out += '</g>'
  if (kind === 2) {
    out +=
      '<g transform="rotate(-15 400 310)">' +
      [120, 135, 200]
        .map(
          (r) =>
            '<ellipse cx="400" cy="310" rx="' +
            r +
            '" ry="' +
            r / 5 +
            '" stroke="' +
            light +
            '" fill="none"/>',
        )
        .join('') +
      '</g>'
  }
  for (let i = 0; i < 23; i++) {
    let a = rand() * 800,
      b = 190 + rand() * 100 + (kind ? 170 : 0)
    out += path('M' + a + ' ' + b + 'q35 -5 58 -5q24 -12 46 -1l62 6Z', '#ffda9a36')
  }
  function pine(a, b, h, c) {
    return (
      '<use href="#' +
      id +
      'pine" transform="translate(' +
      a +
      ' ' +
      b +
      ') scale(' +
      h / 100 +
      ')" color="' +
      c +
      '"/>'
    )
  }
  for (let i = 0; i < 4; i++) {
    let d = 'M-5 530',
      trees = '',
      c = [url('m'), near, url('l'), ink][i]
    for (let a = 0; a <= 805; a += 5) {
      let b =
        (kind ? 456 : 273) +
        i * 46 -
        Math.abs(a - 400) * 0.24 +
        Math.sin(a * 0.021 + i * 3) * 22 +
        Math.sin(a * 0.043 + i) * 9 +
        rand() * 7
      d += 'L' + a + ' ' + b.toFixed(1)
      if (i === 2 || i === 3)
        trees += pine(
          a,
          b + 7,
          10 + (rand() * (i === 3 ? 95 : 45) * Math.abs(a - 400)) / 300,
          i == 3 ? ink : near,
        )
    }
    out += path(d + 'L805 530Z', c) + trees
  }
  for (let a of [25, 90, 130, 684, 723, 765, 792]) out += pine(a, 520, 165 + rand() * 180, ink)
  if (!kind)
    for (let i = 0; i < 8; i++)
      out += path(
        'M' +
          (495 + rand() * 140) +
          ' ' +
          (99 + rand() * 85) +
          'q10 1 15 9q2 -9 16 -13q-12 6 -15 17q-6 -9 -16 -13',
        ink,
      )
  if (kind) {
    let drawing = ''
    const rect = (x, y, w, h, r, c, s = 'none', sw = 1) =>
      '<rect x="' +
      x +
      '" y="' +
      y +
      '" width="' +
      w +
      '" height="' +
      h +
      '" rx="' +
      r +
      '" fill="' +
      c +
      '" stroke="' +
      s +
      '" stroke-width="' +
      sw +
      '"/>'
    if (kind === 1) {
      for (let j = 0; j < 5; j++) {
        let w = [292, 248, 276, 212, 192][j],
          a = -w / 2 + [0, 15, -10, 5, -8][j]
        drawing +=
          '<g transform="translate(400 ' +
          (444 - j * 41) +
          ') rotate(' +
          [0, -1, 1, -2, -6][j] +
          ')">' +
          rect(a, 0, w, 41, 9, [far, ink, mid, near, far][j], light, 2)
        for (let x of [a + 15, a + 21, a + w - 15, a + w - 21])
          drawing += path('M' + x + ' 3v35', 'none', light, 2)
        drawing += path('M-48 21h33m30 0h33M-9 21l9 -9 9 9 -9 9Z', light, light, 2) + '</g>'
      }
    }
    if (kind === 2) {
      drawing =
        path('M287 394V352A113 113 0 0 1 513 352V394', 'none', ink, 32) +
        path('M287 394V352A113 113 0 0 1 513 352V394', 'none', light, 14)
      for (let side of [-1, 1])
        drawing +=
          '<g transform="translate(400 400) scale(' +
          side +
          ' 1) rotate(-10 100 0)">' +
          rect(82, -47, 61, 99, 25, url('b'), ink, 5) +
          rect(69, -58, 31, 119, 14, near, light, 4) +
          '</g>'
      for (let i = -8; i <= 8; i++) {
        let h = rand() * 32 + 7
        drawing += rect(397 + i * 7, 383 - h, 4, h * 2, 2, light)
      }
    }
    if (kind === 3) {
      drawing =
        path(
          'M411 207C428 303 302 310 339 387Q309 370 305 331C244 510 540 552 491 318Q483 355 459 366C487 287 424 263 411 207',
          url('b'),
          light,
          3,
        ) +
        path(
          'M409 333C411 379 334 395 378 462C412 504 480 430 427 389Q434 413 414 418Q433 374 409 333',
          '#fff9cb',
        )
    }
    const label = (x, y, t, c, size, anchor = 'middle', weight = 600) =>
      '<text x="' +
      x +
      '" y="' +
      y +
      '" fill="' +
      c +
      '" font-size="' +
      size +
      '" font-weight="' +
      weight +
      '" text-anchor="' +
      anchor +
      '" font-family="Inter,Arial,sans-serif">' +
      t +
      '</text>'
    const panel = (x, y, w, h) => rect(x, y, w, h, 22, '#0b1019', light, 1).replace('/>', ' fill-opacity=".62" stroke-opacity=".35"/>')
    if (kind === 4 && data[year].rating) {
      const counts = data[year].rating.counts,
        most = Math.max(...counts)
      drawing += '<g>' + panel(222, 226, 356, 262)
      for (let k = 4; k >= 0; k--) {
        const y = 256 + (4 - k) * 46,
          w = most ? (196 * counts[k]) / most : 0
        drawing +=
          label(262, y + 23, k + 1, light, 22, 'end', 700) +
          path(
            'M' + 276 + ' ' + (y + 8) + 'l3.5 7 7.7 1.1-5.6 5.4 1.3 7.7-6.9-3.6-6.9 3.6 1.3-7.7-5.6-5.4 7.7-1.1z',
            light,
          ) +
          rect(300, y + 4, 196, 26, 9, '#ffffff', 'none').replace('/>', ' fill-opacity=".08"/>') +
          (w ? rect(300, y + 4, Math.max(w, 10), 26, 9, k === 4 ? light : mid, light, 1) : '') +
          label(552, y + 24, counts[k], '#fff6de', 22, 'end', 700)
      }
      drawing += '</g>'
    } else if (kind === 4) {
      for (let i = -2; i <= 2; i++) {
        let d = ''
        for (let j = 0; j < 10; j++) {
          let a = (j * Math.PI) / 5,
            r = (j % 2 ? 13 : 30) * (i === 0 ? 1.4 : 1)
          d +=
            (j ? 'L' : 'M') +
            (400 + i * 72 + Math.sin(a) * r) +
            ' ' +
            (290 + i * i * 12 - Math.cos(a) * r)
        }
        drawing += path(d + 'Z', url('b'), light, 2)
      }
      drawing += '<g transform="translate(400 470) scale(.68)">'
      for (let k of [-1, 1])
        drawing +=
          '<g transform="scale(' +
          k +
          ' 1)">' +
          path('M0 0Q51 -20 220 -22L166 -108Q52 -130 0 -55Z', url('b'), light, 3) +
          path('M0 0Q51 -70 194 -42L153 -118Q52 -150 0 -55Z', '#fff3c6', mid, 3) +
          '</g>'
      drawing += '</g>'
    }
    if (kind === 5) {
      const months = data[year].calendar,
        max = Math.max(...months),
        peak = months.indexOf(max)
      drawing += panel(222, 196, 356, 300)
      drawing += path('M240 452h320', 'none', light, 1.5).replace('/>', ' stroke-opacity=".5"/>')
      for (let i = 0; i < 12; i++) {
        const h = max ? (190 * months[i]) / max : 0,
          x = 246 + i * 26
        drawing +=
          (h ? rect(x, 452 - h, 18, h, 6, i === peak ? light : mid, light, 1) : '') +
          label(x + 9, 478, 'JFMAMJJASOND'[i], i === peak ? light : '#fff6de', 15, 'middle', i === peak ? 700 : 500)
      }
      if (max)
        drawing += label(
          Math.min(Math.max(255 + peak * 26, 270), 530),
          452 - 190 - 14,
          runtime(max),
          light,
          18,
          'middle',
          700,
        )
    }
    if (kind === 6) {
      drawing =
        path('M310 337v12a90 90 0 0 0 180 0v-12M400 440v35m-58 0h116', 'none', light, 13) +
        rect(337, 235, 126, 177, 60, url('b'), ink, 6)
      for (let i = 0; i < 6; i++) drawing += rect(354, 275 + i * 17, 92, 9, 4, ink)
    }
    out += '<g class="illustration">' + drawing + '</g>'
  } else {
    out +=
      '<g class="book" transform="translate(400 ' +
      (kind ? 464 : 433) +
      ') scale(' +
      (kind ? 0.64 : 1) +
      ')">'
    for (let side of [-1, 1]) {
      out += '<g transform="scale(' + side + ' 1)">'
      out += path('M0 8Q40 2 72 -9L256 -27L192 -81L0 -38Z', '#612c25', '#ffc26a', 4)
      out += path('M0 0Q38 -15 83 -17L241 -36L181 -94L0 -44Z', url('b'))
      for (let i = 0; i < 8; i++)
        out += path('M0 -3Q54 -' + (22 + i * 4) + ' 236 -' + (37 + i * 2), 'none', '#a14b24', 0.9)
      for (let i = 0; i < 6; i++)
        out += path(
          'M0 -3Q65 -' +
            (37 + i * 16) +
            ' ' +
            (231 - i * 11) +
            ' -' +
            (53 + i * 7) +
            'l-46 -57Q51 -149 0 -52Z',
          url('b'),
          '#fff3bd',
          1.3,
        )
      for (let i = 0; i < 7; i++)
        out += path(
          'M19 -' + (18 + i * 6) + 'q53 -71 ' + (133 - i * 7) + ' -74',
          'none',
          '#d99752',
          1,
        )
      out += '</g>'
    }
    out += '</g>'
  }
  if (!kind) {
    for (let i = 0; i < 16; i++) {
      let a = 400 + (rand() - 0.5) * 330,
        b = 180 + rand() * 175
      out +=
        '<g transform="translate(' +
        a +
        ' ' +
        b +
        ') rotate(' +
        (rand() * 110 - 55) +
        ') scale(' +
        (rand() * 0.9 + 0.3) +
        ')">' +
        path('M0 0Q13 -13 33 -4L26 -27Q11 -34 -4 -23Z', url('b')) +
        '</g>'
    }
    for (let i = 0; i < 150; i++)
      out += circle(400 + (rand() - 0.5) * 485, 215 + rand() * 248, rand() * 2, '#ffce73')
  }
  return out + '</svg>'
}
const data = Object.fromEntries(payload.map((r) => [r.year, r]))
let year = payload[0].year,
  other = payload[1]?.year,
  index = 0,
  mode = '',
  serial = 0
const pictures = new Map()
const escapeText = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
function runtime(seconds) {
  if (seconds < 60) return Math.round(seconds) + 's'
  const m = Math.round(seconds / 60)
  return [Math.floor(m / 60) ? Math.floor(m / 60) + 'h' : '', m % 60 ? (m % 60) + 'm' : '']
    .filter(Boolean)
    .join(' ')
}
const lengths = (y) => data[y].lengths
const count = (n, what) => n + ' ' + what + (n === 1 ? '' : 's')
function cards() {
  const r = data[year],
    f = r.feature
  return [
    ['Year in review', 'Your year in books', ''],
    r.books && [
      'Books finished',
      count(r.books, 'book'),
      'You reached the last page ' + (r.books === 1 ? 'once.' : r.books + ' times.'),
    ],
    r.seconds && [
      'Time listening',
      runtime(r.seconds),
      runtime(r.seconds / r.days) + ' per active day.',
    ],
    r.streak && ['Longest streak', count(r.streak, 'day'), 'Your longest run of listening days.'],
    r.rating
      ? [
          'Your ratings',
          r.rating.average.toFixed(1) + ' stars',
          'Your average across ' + count(r.rating.rated, 'rated book') + '.',
        ]
      : f && [
          'Last book finished',
          f.title || 'Last page turned',
          f.author ? 'By ' + f.author : 'Finished in ' + year,
        ],
    r.month && ['Busiest month', r.month, runtime(Math.max(...r.calendar)) + ' in one month.'],
    r.narrator && [
      'Top narrator',
      r.narrator.name,
      'The voice behind ' + count(r.narrator.count, 'book') + '.',
    ],
    r.timed && ['Longest audiobook', runtime(r.lengths[0]), r.longest],
    r.timed > 1 && ['Shortest audiobook', runtime(r.lengths[1]), r.shortest],
    r.timed && [
      'Average book length',
      runtime(r.lengths[2]),
      count(r.timed, 'finished audiobook') + ' with known runtime.',
    ],
    r.author && [
      'Top author',
      r.author.name,
      count(r.author.count, 'book') + ' from the same imagination.',
    ],
    r.peak && [
      'Biggest listening day',
      runtime(r.peak.seconds),
      new Date(r.peak.date + 'T00:00:00').toLocaleDateString('en', {
        month: 'long',
        day: 'numeric',
      }) + ' was your biggest day.',
    ],
    r.weekday && [
      'Favorite listening day',
      r.weekday + 's',
      runtime(Math.max(...r.weekdays)) + ' across all your ' + r.weekday + 's.',
    ],
  ]
}
const ids = () => cards().flatMap((card, i) => (card ? [i] : []))
const stats = () =>
  '<div class="stats">' +
  [
    [data[year].books, 'Books finished'],
    [runtime(data[year].seconds), 'Listened'],
    [data[year].days, 'Days listening'],
  ]
    .map(([v, s]) => '<div><b>' + v + '</b>' + s + '</div>')
    .join('') +
  '</div>'
let host
function notify(message) {
  host?.postMessage(message)
}
window.addEventListener('message', (e) => {
  if (e.source !== parent || e.data !== 'review-ready' || !e.ports[0] || host) return
  host = e.ports[0]
  host.onmessage = receive
  notify({ type: 'opened', year })
})
function receive({ data: message }) {
  if (typeof message === 'string') {
    try {
      message = JSON.parse(message)
    } catch {
      return
    }
  }
  if (
    !message ||
    message.type !== 'cover' ||
    !/^data:image\/(jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$/.test(message.src)
  )
    return
  const key = message.year + '-' + message.kind
  pictures.set(key, message.src)
  document.querySelectorAll('img[data-cover]').forEach((img) => {
    if (img.dataset.cover === key) img.src = message.src
  })
}

function jacket(i) {
  if (!data[year].covers[i]) return ''
  const key = year + '-' + i
  return (
    '<img alt="" class="jacket" data-cover="' +
    key +
    '" ' +
    (pictures.has(key) ? 'src="' + pictures.get(key) + '"' : '') +
    '>'
  )
}

const mobile = document.body.classList.contains('mobile'),
  $ = (s) => document.querySelector(s)
const icons = {
  pause: 'M8 5v14M16 5v14',
  play: 'M6 4l13 8-13 8z',
  share: 'M12 15V3m-5 5 5-5 5 5M5 11H3v10h18V11h-2',
  compare: 'M4 19V9h5v10zM15 19V4h5v15z',
  next: 'M9 5l7 7-7 7',
  prev: 'M15 5l-7 7 7 7',
  close: 'M5 5l14 14M5 19 19 5',
  down: 'M6 9l6 6 6-6',
  download: 'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
}
const icon = (k) =>
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
  icons[k] +
  '"/></svg>'
const button = (action, k, label = '', cls = '') =>
  '<button class="' +
  cls +
  '" data-act="' +
  action +
  '" aria-label="' +
  (label ||
    {
      motion: 'Pause animation',
      compare: 'Compare years',
      browse: 'Browse cards',
      next: 'Next card',
      previous: 'Previous card',
    }[action] ||
    (action.startsWith('save') ? 'Share ' + cards()[+action.slice(4)][0] : action)) +
  '">' +
  (k ? icon(k) : '') +
  label +
  '</button>'
const years = (value, exclude) =>
  '<label class="year">' +
  value +
  icon('down') +
  '<select aria-label="' +
  (exclude ? 'Compare with' : 'Review year') +
  '">' +
  Object.keys(data)
    .reverse()
    .filter((y) => +y !== exclude)
    .map((y) => '<option ' + (+y === value ? 'selected' : '') + '>' + y + '</option>')
    .join('') +
  '</select></label>'
const flame = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyMjAgMjQzIiB3aWR0aD0iMjIwIiBoZWlnaHQ9IjI0MyIgcm9sZT0iaW1nIiBhcmlhLWxhYmVsPSJGbGFtZSBsb2dvIj4KICA8ZGVmcz4KICAgIDxsaW5lYXJHcmFkaWVudCBpZD0iZmxhbWVHb2xkIiB4MT0iNTgiIHkxPSIxMiIgeDI9IjE2NiIgeTI9IjIzMiIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgogICAgICA8c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNFOEI4NjYiLz4KICAgICAgPHN0b3Agb2Zmc2V0PSIwLjQ4IiBzdG9wLWNvbG9yPSIjQzk5NTQzIi8+CiAgICAgIDxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI0E2NkUyNyIvPgogICAgPC9saW5lYXJHcmFkaWVudD4KICA8L2RlZnM+CiAgPHBhdGggZD0iTSAxMDcuMDAgMTEuMDAgQyAxMDMuMzMgOS4zMywgMTA3LjY3IDIxLjUwLCAxMDcuMDAgMjYuMDAgQyAxMDYuMzMgMzAuNTAsIDEwNy4xNyAzMC42NywgMTAzLjAwIDM4LjAwIEMgOTguODMgNDUuMzMsIDg1LjMzIDYyLjUwLCA4Mi4wMCA3MC4wMCBDIDc4LjY3IDc3LjUwLCA4MS4xNyA3OC42NywgODMuMDAgODMuMDAgQyA4NC44MyA4Ny4zMywgOTIuMDAgOTIuMDAsIDkzLjAwIDk2LjAwIEMgOTQuMDAgMTAwLjAwLCA5MS4xNyAxMDMuMzMsIDg5LjAwIDEwNy4wMCBDIDg2LjgzIDExMC42NywgODIuNjcgMTE2LjUwLCA4MC4wMCAxMTguMDAgQyA3Ny4zMyAxMTkuNTAsIDc0LjY3IDEyMC41MCwgNzMuMDAgMTE2LjAwIEMgNzEuMzMgMTExLjUwLCA3Mi4wMCA5OC4wMCwgNzAuMDAgOTEuMDAgQyA2OC4wMCA4NC4wMCwgNjUuODMgNjguMTcsIDYxLjAwIDc0LjAwIEMgNTYuMTcgNzkuODMsIDQ1LjE3IDExMy4wMCwgNDEuMDAgMTI2LjAwIEMgMzYuODMgMTM5LjAwLCAzNi41MCAxNDMuNTAsIDM2LjAwIDE1Mi4wMCBDIDM1LjUwIDE2MC41MCwgMzYuMzMgMTY5LjMzLCAzOC4wMCAxNzcuMDAgQyAzOS42NyAxODQuNjcsIDQxLjMzIDE5MC42NywgNDYuMDAgMTk4LjAwIEMgNTAuNjcgMjA1LjMzLCA1OS4zMyAyMTUuMzMsIDY2LjAwIDIyMS4wMCBDIDcyLjY3IDIyNi42NywgODIuMzMgMjMwLjMzLCA4Ni4wMCAyMzIuMDAgQyA4OS42NyAyMzMuNjcsIDg5LjMzIDIzMy4xNywgODguMDAgMjMxLjAwIEMgODYuNjcgMjI4LjgzLCA4MC44MyAyMjQuMTcsIDc4LjAwIDIxOS4wMCBDIDc1LjE3IDIxMy44MywgNzIuMDAgMjA4LjAwLCA3MS4wMCAyMDAuMDAgQyA3MC4wMCAxOTIuMDAsIDY5LjgzIDE3OS44MywgNzIuMDAgMTcxLjAwIEMgNzQuMTcgMTYyLjE3LCA3NC41MCAxNjAuNjcsIDg0LjAwIDE0Ny4wMCBDIDkzLjUwIDEzMy4zMywgMTIwLjUwIDEwMS44MywgMTI5LjAwIDg5LjAwIEMgMTM3LjUwIDc2LjE3LCAxMzQuMDAgNzYuMDAsIDEzNS4wMCA3MC4wMCBDIDEzNi4wMCA2NC4wMCwgMTM2LjAwIDU4LjY3LCAxMzUuMDAgNTMuMDAgQyAxMzQuMDAgNDcuMzMsIDEzMy42NyA0My4wMCwgMTI5LjAwIDM2LjAwIEMgMTI0LjMzIDI5LjAwLCAxMTAuNjcgMTIuNjcsIDEwNy4wMCAxMS4wMCBaIiBmaWxsPSJ1cmwoI2ZsYW1lR29sZCkiLz4KICA8cGF0aCBkPSJNIDE2NS4wMCA3Mi4wMCBDIDE2Mi41MCA3Mi4zMywgMTU1LjgzIDgyLjUwLCAxNTMuMDAgOTAuMDAgQyAxNTAuMTcgOTcuNTAsIDE0OS42NyAxMTIuMTcsIDE0OC4wMCAxMTcuMDAgQyAxNDYuMzMgMTIxLjgzLCAxNDQuNjcgMTE5LjMzLCAxNDMuMDAgMTE5LjAwIEMgMTQxLjMzIDExOC42NywgMTM5LjgzIDExOC44MywgMTM4LjAwIDExNS4wMCBDIDEzNi4xNyAxMTEuMTcsIDEzNC41MCA5Ni4xNywgMTMyLjAwIDk2LjAwIEMgMTI5LjUwIDk1LjgzLCAxMjQuMDAgMTA3LjY3LCAxMjMuMDAgMTE0LjAwIEMgMTIyLjAwIDEyMC4zMywgMTIxLjY3IDEyNi42NywgMTI2LjAwIDEzNC4wMCBDIDEzMC4zMyAxNDEuMzMsIDE0My42NyAxNTAuMzMsIDE0OS4wMCAxNTguMDAgQyAxNTQuMzMgMTY1LjY3LCAxNTcuMTcgMTcxLjE3LCAxNTguMDAgMTgwLjAwIEMgMTU4LjgzIDE4OC44MywgMTU3LjAwIDIwMi4zMywgMTU0LjAwIDIxMS4wMCBDIDE1MS4wMCAyMTkuNjcsIDEzOS4wMCAyMzAuMDAsIDE0MC4wMCAyMzIuMDAgQyAxNDEuMDAgMjM0LjAwLCAxNTQuMDAgMjI3LjAwLCAxNjAuMDAgMjIzLjAwIEMgMTY2LjAwIDIxOS4wMCwgMTcxLjUwIDIxMy42NywgMTc2LjAwIDIwOC4wMCBDIDE4MC41MCAyMDIuMzMsIDE4NC4zMyAxOTUuMDAsIDE4Ny4wMCAxODkuMDAgQyAxODkuNjcgMTgzLjAwLCAxOTEuNTAgMTgxLjAwLCAxOTIuMDAgMTcyLjAwIEMgMTkyLjUwIDE2My4wMCwgMTk0LjAwIDE0OS4wMCwgMTkwLjAwIDEzNS4wMCBDIDE4Ni4wMCAxMjEuMDAsIDE3Mi4xNyA5OC41MCwgMTY4LjAwIDg4LjAwIEMgMTYzLjgzIDc3LjUwLCAxNjcuNTAgNzEuNjcsIDE2NS4wMCA3Mi4wMCBaIiBmaWxsPSJ1cmwoI2ZsYW1lR29sZCkiLz4KICA8cGF0aCBkPSJNIDExNS4wMCAxNTguMDAgQyAxMTAuMDAgMTU2LjY3LCAxMDQuODMgMTY1LjAwLCAxMDIuMDAgMTcwLjAwIEMgOTkuMTcgMTc1LjAwLCA5Ny44MyAxODMuNTAsIDk4LjAwIDE4OC4wMCBDIDk4LjE3IDE5Mi41MCwgOTkuMTcgMTk0LjE3LCAxMDMuMDAgMTk3LjAwIEMgMTA2LjgzIDE5OS44MywgMTE3LjgzIDIwMS4xNywgMTIxLjAwIDIwNS4wMCBDIDEyNC4xNyAyMDguODMsIDExOS44MyAyMTkuMzMsIDEyMi4wMCAyMjAuMDAgQyAxMjQuMTcgMjIwLjY3LCAxMzEuNTAgMjEzLjgzLCAxMzQuMDAgMjA5LjAwIEMgMTM2LjUwIDIwNC4xNywgMTM3LjMzIDE5Ni4xNywgMTM3LjAwIDE5MS4wMCBDIDEzNi42NyAxODUuODMsIDEzNS42NyAxODMuNTAsIDEzMi4wMCAxNzguMDAgQyAxMjguMzMgMTcyLjUwLCAxMjAuMDAgMTU5LjMzLCAxMTUuMDAgMTU4LjAwIFoiIGZpbGw9InVybCgjZmxhbWVHb2xkKSIvPgo8L3N2Zz4K'
const brand =
  '<strong><img alt="" src="' +
  flame +
  '"><span class="wm" aria-label="HearthShelf"><span>Hearth</span><b>Shelf</b></span></strong>'

function fireplace() {
  return (
    '<div class="room" aria-hidden="true"><img src="' +
    hearthImage +
    '" alt=""><div class="fire"></div>' +
    Array.from(
      { length: 32 },
      (_, i) =>
        '<i style="--dx:' +
        Math.sin(i * 3.7) * 92 +
        'px;--delay:-' +
        i * 0.47 +
        's;--time:' +
        (3 + (i % 6) * 0.58) +
        's;left:' +
        (48 + Math.sin(i) * 3) +
        '%"></i>',
    ).join('') +
    '</div>'
  )
}
const colors = [
  '#1d1514',
  '#521f30',
  '#28194b',
  '#08383a',
  '#331e49',
  '#132754',
  '#452433',
  '#152945',
  '#462347',
  '#123237',
  '#392239',
  '#281a14',
  '#19223d',
]
function authorArt(row, line, text) {
  const total = row.author.count
  const colors = ['#803e50', '#295267', '#995434', '#4e466d', '#32625c']
  const gilt = '#ffcf91'
  let art = line('M187 450H613', 6)
  if (total <= 10) {
    const pitch = Math.min(55, 420 / total)
    const half = (pitch - 5) / 2
    for (let j = 0; j < total; j++) {
      const x = 400 + (j - (total - 1) / 2) * pitch
      const h = 136 + Math.abs(Math.sin(j * 2)) * 112
      art += '<g class="spine" style="animation-delay:' + j * 0.07 + 's">' +
        '<rect x="' + (x - half) + '" y="' + (446 - h) + '" width="' + (2 * half) +
        '" height="' + h + '" rx="6" fill="' + colors[j % colors.length] +
        '" stroke="' + gilt + '" stroke-width="2"/>' +
        line('M' + (x - half + 4) + ' ' + (464 - h) + 'H' + (x + half - 4) +
          'm0 6H' + (x - half + 4) +
          'M' + (x - half + 4) + ' 424H' + (x + half - 4) + 'm0 6H' + (x - half + 4), 2) +
        text(x, 405, j + 1, 22) + '</g>'
    }
    return art
  }

  // Keep the illustration and its export identical, even when reopening a card.
  const titles = [...(row.authorTitles || [])]
  let seed = row.year + total
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const left = Math.min(9, Math.ceil(total / 2) + 1)
  const stacks = [left, Math.min(8, total - left)]
  const canvas = document.createElement('canvas').getContext('2d')
  canvas.font = 'bold 17px Georgia, serif'
  const label = (title, width) => {
    if (canvas.measureText(title).width <= width) return title
    const chars = Array.from(title).slice(0, 24)
    while (chars.length && canvas.measureText(chars.join('') + '…').width > width) chars.pop()
    return chars.join('').trimEnd() + '…'
  }
  for (let side = 0; side < 2; side++) {
    let y = 447
    const levels = stacks[side]
    for (let j = 0; j < levels; j++) {
      const x = (side ? 505 : 295) + Math.round(random() * 14 - 7)
      const width = 166 + Math.round(random() * 28)
      const height = Math.min(36, Math.floor(240 / levels)) + Math.round(random() * 4 - 2)
      y -= height
      const tilt = (random() - 0.5) * 1.4
      const name = j % 2 === side && titles.length
        ? titles.splice(Math.floor(random() * titles.length), 1)[0] : ''
      const color = colors[(j * 2 + side + row.year) % colors.length]
      art += '<g transform="translate(' + (x - width / 2) + ' ' + y + ') rotate(' + tilt + ' ' + width / 2 + ' 0)">' +
        '<g class="falling-book" style="animation-delay:' + (j * 145 + side * 72) + 'ms">' +
        '<rect width="' + width + '" height="' + height + '" rx="5" fill="' + color + '" stroke="' + gilt + '" stroke-width="1.6"/>' +
        line('M4 4H' + (width - 4), 2, '#ffffff36') +
        line('M4 ' + (height - 4) + 'H' + (width - 4), 4, '#160d203d')
      for (const edge of [11, 16, width - 16, width - 11])
        art += line('M' + edge + ' 2V' + (height - 2), 1.5, gilt)
      if (name) {
        art += '<g font-weight="bold">' + text(width / 2, height / 2 + 6, escapeText(label(name, width - 43)), 17) + '</g>'
      } else {
        art += line('M' + (width / 2 - 40) + ' ' + height / 2 + 'h27m26 0h27', 1.5, gilt) +
          line('M' + (width / 2 - 6) + ' ' + height / 2 + 'l6 -5 6 5 -6 5Z', 1.6, gilt)
      }
      art += '</g></g>'
    }
  }
  return art
}

function weekdayArt(row, line, text) {
  const peak = Math.max(...row.weekdays)
  const base = 416
  let graph = ''
  for (let tick = 0; tick <= 4; tick++) {
    graph += line('M190 ' + (base - tick * 44) + 'H610', tick ? 1 : 2, tick ? '#ffffff29' : '#ffffff73')
  }
  row.weekdays.forEach((seconds, day) => {
    const x = 220 + day * 60
    const height = peak ? 176 * seconds / peak : 0
    const y = base - height
    const best = seconds > 0 && seconds === peak
    const ink = best ? '#ffcf80' : '#f5efff'
    const fill = best ? '#ffbf69' : '#b6b1f6'
    const minutes = Math.round(seconds / 60)
    const value = minutes >= 60 ? Math.floor(minutes / 60) + 'h' : runtime(seconds)
    graph += '<g class="weekday" font-weight="' + (best ? 'bold' : 'normal') + '">'
    if (height) {
      const r = Math.min(height, 8)
      graph += '<path fill="' + fill + '" d="M' + (x - 16) + ' ' + base + 'V' + (y + r) +
        'q0 -' + r + ' ' + r + ' -' + r + 'h' + (32 - 2 * r) + 'q' + r + ' 0 ' + r + ' ' + r + 'V' + base + 'Z"/>'
    }
    const remainder = minutes >= 60 && minutes % 60
    graph += text(x, y - (remainder ? 29 : 10), value, value.length > 4 ? 16 : 19, ink)
    if (remainder) graph += text(x, y - 10, remainder + 'm', 16, ink)
    graph += text(x, 448, ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'][day], 22, ink) + '</g>'
  })
  return graph
}

function special(id, i) {
  let accent = ['#ffba60', '#ff99b6', '#85ecd5', '#ffc788', '#ffb257', '#b6adff'][i - 7]
  let a =
    '<svg class="art special" viewBox="0 0 800 520" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="' +
    id +
    '"><stop stop-color="' +
    accent +
    '" stop-opacity=".32"/><stop offset="1" stop-color="' +
    accent +
    '" stop-opacity="0"/></radialGradient></defs><ellipse cx="400" cy="338" rx="370" ry="220" fill="url(#' +
    id +
    ')"/>'
  const line = (d, w, c = accent, cls = '') =>
    '<path class="' +
    cls +
    '" d="' +
    d +
    '" fill="none" stroke="' +
    c +
    '" stroke-width="' +
    w +
    '" stroke-linecap="round"/>'
  const text = (x, y, t, s = 23, c = '#fff2cd') =>
    '<text x="' +
    x +
    '" y="' +
    y +
    '" font-family="Georgia,serif" font-size="' +
    s +
    '" text-anchor="middle" fill="' +
    c +
    '">' +
    t +
    '</text>'
  const dot = (x, y, r, c, delay) =>
    '<circle class="spark" style="animation-delay:-' +
    delay +
    's" cx="' +
    x +
    '" cy="' +
    y +
    '" r="' +
    r +
    '" fill="' +
    c +
    '"/>'
  for (let j = 0; j < 110; j++) {
    let x = 400 + Math.sin(j * 7.4) * 310,
      y = 140 + ((j * 73) % 374)
    if (Math.abs(x - 400) > (i === 12 ? 222 : 186)) a += dot(x, y, 1.2 + (j % 3), accent, j * 0.27)
  }
  if (i === 7 || i === 8) {
    let mins = lengths(year)[i - 7] / 60
    for (let j = 0; j < 60; j++) {
      let t = (j * Math.PI) / 30,
        r = j % 5 ? 123 : 113
      a += line(
        'M' +
          (400 + r * Math.sin(t)) +
          ' ' +
          (332 - r * Math.cos(t)) +
          'L' +
          (400 + 133 * Math.sin(t)) +
          ' ' +
          (332 - 133 * Math.cos(t)),
        j % 5 ? 2 : 5,
        j % 5 ? accent : '#fff5d5',
      )
    }
    a +=
      '<circle cx="400" cy="332" r="146" stroke="' +
      accent +
      '" fill="none"/><g class="hand">' +
      line('M400 332V232', 3) +
      dot(400, 232, 8, '#fff4cd', 1) +
      '</g>'
    a +=
      '<g transform="rotate(' +
      ((mins / 2) % 360) +
      ' 400 332)">' +
      line('M400 332V263', 9, '#fff4cd') +
      '</g>' +
      dot(400, 332, 10, accent, 2)
    a += text(400, 394, i === 7 ? 'Hours' : 'Minutes', 23)
  } else if (i === 9) {
    let [long, short, avg] = lengths(year)
    ;[short, avg, long].forEach((v, j) => {
      let y = 247 + j * 88
      a +=
        text(285, y, ['Shortest', 'Average', 'Longest'][j], 25) +
        text(505, y, runtime(v), 25) +
        line('M235 ' + (y + 25) + 'h330', 10, '#ffffff25') +
        line(
          'M235 ' + (y + 25) + 'h' + Math.max(2, (330 * v) / long),
          10,
          j === 1 ? '#ffce80' : accent,
          'measure',
        )
    })
  } else if (i === 10) {
    a += authorArt(data[year], line, text)
  } else if (i === 12) {
    a += weekdayArt(data[year], line, text)
  }
  return a + '</svg>'
}
function scene(i) {
  if (!i || i === 11) return fireplace()
  let id = 'a' + serial++
  return i < 7 ? art(id, i) : special(id, i)
}

function poster(i) {
  let [tag, title, copy] = cards()[i]
  return (
    '<article style="--base:' +
    colors[i] +
    '" class="poster p' +
    i +
    '">' +
    scene(i) +
    jacket(i) +
    '<div class="words"><small>' +
    year +
    ' &nbsp; / &nbsp; ' +
    tag +
    '</small><h2 class="' +
    (title.length > 14 ? 'long' : '') +
    '">' +
    escapeText(title) +
    '</h2>' +
    (i ? '<p>' + escapeText(copy) + '</p>' : stats()) +
    '</div></article>'
  )
}
const motion = () =>
  button(
    'motion',
    document.body.classList.contains('still') ? 'play' : 'pause',
    '',
    'motion',
  ).replace(
    'Pause animation',
    document.body.classList.contains('still') ? 'Resume animation' : 'Pause animation',
  )
const nav = () =>
  button('previous', 'prev') +
  button('share', 'share', 'Share card', 'primary') +
  button('next', 'next')
const progress = () =>
  '<div class="progress">' +
  ids()
    .map(
      (i) =>
        '<button aria-label="' +
        cards()[i][0] +
        '" data-act="go' +
        i +
        '" class="' +
        (i <= index ? 'lit' : '') +
        '"></button>',
    )
    .join('') +
  '</div>'
document.body.innerHTML = '<main></main><dialog></dialog>'
const dlg = $('dialog')
function render() {
  const all = ids()
  const head =
    '<header>' +
    brand +
    years(year) +
    (other ? button('compare', 'compare', mobile ? '' : 'Compare years') : '') +
    (mobile ? button('browse', 'grid') : button('summary', 'share', 'Share year', 'primary')) +
    '</header>'
  const empty =
    all.length === 1 ? '<p class="empty">Your highlights will appear here as you listen.</p>' : ''
  $('main').innerHTML =
    head +
    (mobile
      ? progress() +
        '<section aria-live="polite">' +
        poster(index) +
        motion() +
        '</section>' +
        empty +
        '<nav>' +
        nav() +
        '</nav>'
      : '<div class="hero">' +
        scene(0) +
        motion() +
        '<div class="intro"><small>' +
        year +
        ' &nbsp; / &nbsp; Year in review</small><h1>Your year<br>in books</h1>' +
        stats() +
        '</div></div>' +
        empty +
        (all.length > 1
          ? '<div class="row"><h2>Your highlights</h2><span>' +
            count(all.length - 1, 'card') +
            '</span></div><section class="gallery">' +
            all
              .slice(1)
              .map(
                (i) =>
                  '<div class="tile"><button class="open" data-act="go' +
                  i +
                  '">' +
                  poster(i) +
                  '</button>' +
                  button('save' + i, 'share') +
                  '</div>',
              )
              .join('') +
            '</section>'
          : ''))
  notify({ type: 'opened', year })
}
function compare() {
  const values = (r) => [
    r.books,
    r.seconds,
    r.days,
    r.streak,
    r.month,
    Math.max(...r.calendar),
    ...r.lengths,
    r.peak?.seconds,
    r.days ? r.seconds / r.days : null,
  ]
  let a = values(data[year]),
    b = values(data[other])
  modal(
    '<h2>Compare years</h2><div class="line"><span></span><b>' +
      year +
      '</b>' +
      years(other, year) +
      '</div>' +
      [
        'Books finished',
        'Listened',
        'Days listening',
        'Longest streak',
        'Busiest month',
        'Peak month',
        'Longest book',
        'Shortest book',
        'Average book',
        'Biggest day',
        'Per active day',
      ]
        .map((label, i) => {
          const fmt = (n) => (i === 1 || i >= 5 ? runtime(n) : String(n))
          const missing = (n) => n == null || (!n && i >= 4)
          if (missing(a[i]) && missing(b[i])) return ''
          let diff = missing(a[i]) || missing(b[i]) || i === 4 ? 0 : Math.round(a[i] - b[i])
          return (
            '<div class="line"><span>' +
            label +
            (diff ? '<em>' + (diff > 0 ? '+' : '−') + fmt(Math.abs(diff)) + '</em>' : '') +
            '</span>' +
            [a, b]
              .map(
                (d) =>
                  '<b>' +
                  (missing(d[i]) ? 'N/A' : fmt(d[i])) +
                  (i === 4 || missing(d[i])
                    ? ''
                    : '<i style="width:' +
                      (100 * d[i]) / Math.max(a[i] || 0, b[i] || 0, 1) +
                      '%"></i>') +
                  '</b>',
              )
              .join('') +
            '</div>'
          )
        })
        .join('') +
      button('switch', null, 'View ' + other + ' review', 'primary'),
    'compare',
  )
}

function modal(content, name) {
  mode = name
  dlg.scrollTop = 0
  dlg.className = name
  dlg.innerHTML = button('close', 'close') + content
  if (!dlg.open) dlg.showModal()
}

function step(n) {
  const list = ids()
  show(list[(list.indexOf(index) + n + list.length) % list.length])
}
function show(i) {
  index = i
  if (mobile) {
    dlg.close()
    render()
  } else modal(poster(index) + motion() + '<nav>' + nav() + '</nav>', 'view')
}
function change(y) {
  if (y === other) other = year
  year = y
  index = 0
  dlg.close()
  render()
}
document.onchange = (e) => {
  if (e.target.tagName !== 'SELECT') return
  if (e.target.closest('dialog')) {
    other = +e.target.value
    compare()
  } else change(+e.target.value)
}
function act(a) {
  if (a.startsWith('go')) return show(+a.slice(2))
  if (a.startsWith('save')) {
    index = +a.slice(4)
    return exportCard()
  }
  switch (a) {
    case 'motion': {
      let stop = document.body.classList.toggle('still')
      document.querySelectorAll('.motion').forEach((b) => {
        b.innerHTML = icon(stop ? 'play' : 'pause')
        b.setAttribute('aria-label', stop ? 'Resume animation' : 'Pause animation')
      })
      break
    }
    case 'summary':
      index = 0
    case 'share':
      exportCard()
      break
    case 'previous':
      step(-1)
      break
    case 'next':
      step(1)
      break
    case 'close':
      dlg.close()
      break
    case 'compare':
      compare()
      break
    case 'switch':
      change(other)
      break
    case 'browse':
      modal(
        '<h2>' +
          year +
          ' highlights</h2>' +
          ids()
            .map((i) => button('go' + i, 'next', cards()[i][0]))
            .join(''),
        'browse',
      )
      break
  }
}
document.onclick = (e) => {
  let b = e.target.closest('[data-act]')
  if (b) act(b.dataset.act)
  if (e.target === dlg) {
    let r = dlg.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dlg.close()
  }
}
document.onkeydown = (e) => {
  if (e.key === 'Escape' && !dlg.open) notify({ type: 'exit' })
  if (e.target.tagName === 'SELECT' || (dlg.open ? mode !== 'view' : !mobile)) return
  if (e.key === 'ArrowRight') step(1)
  if (e.key === 'ArrowLeft') step(-1)
}
let origin
document.onpointerdown = (e) => {
  origin = e.target.closest('.mobile article,.view article') ? e.clientX : null
}
document.onpointerup = (e) => {
  if (origin != null && Math.abs(e.clientX - origin) > 40) step(origin > e.clientX ? 1 : -1)
  origin = null
}
document.onpointercancel = () => (origin = null)
render()
function exportCard() {
  share().catch(() => {
    if ($('.preview')) $('.preview').textContent = 'Unable to prepare this image. Please try again.'
  })
}
async function wordmark(ctx, y, size) {
  await Promise.all([
    document.fonts.load('400 ' + size + 'px "HS Wordmark"'),
    document.fonts.load('700 ' + size + 'px "HS Wordmark"'),
  ]).catch(() => {})
  const logo = new Image()
  logo.src = flame
  await logo.decode().catch(() => {})
  const family = '"HS Wordmark", Georgia, serif',
    lh = size * 1.25,
    lw = (lh * 220) / 243,
    gap = size * 0.32
  ctx.save()
  ctx.textAlign = 'left'
  ctx.font = '400 ' + size + 'px ' + family
  const a = ctx.measureText('Hearth').width
  ctx.font = '700 ' + size + 'px ' + family
  const b = ctx.measureText('Shelf').width
  let x = 540 - (lw + gap + a + b) / 2
  if (logo.complete && logo.naturalWidth) ctx.drawImage(logo, x, y - size * 0.98, lw, lh)
  x += lw + gap
  ctx.font = '400 ' + size + 'px ' + family
  ctx.fillStyle = '#bd863f'
  ctx.fillText('Hearth', x, y)
  ctx.font = '700 ' + size + 'px ' + family
  ctx.fillStyle = '#f0e6d6'
  ctx.fillText('Shelf', x + a, y)
  ctx.restore()
}
async function share() {
  let i = index,
    [tag, title, copy] = cards()[i],
    name = 'HearthShelf-' + year + '-' + tag.replaceAll(' ', '-') + '.png'
  modal(
    '<h2>Share ' +
      (i ? 'card' : 'year') +
      '</h2><div class="preview">Preparing image…</div><footer></footer><output></output>',
    'sharing',
  )
  const preview = $('.preview'),
    footer = $('footer'),
    output = $('output')
  let canvas = document.createElement('canvas'),
    ctx = canvas.getContext('2d')
  canvas.width = 1080
  canvas.height = 1350
  let room = !i || i === 11,
    img = new Image()
  img.src = room
    ? hearthImage
    : 'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(scene(i).replace('<svg ', '<svg width="1600" height="1040" '))
  await img.decode()
  ctx.fillStyle = colors[i]
  ctx.fillRect(0, 0, 1080, 1350)
  if (room) {
    ctx.drawImage(img, -245, 395, 1570, 892)
    let shade = ctx.createLinearGradient(0, 395, 0, 1250)
    shade.addColorStop(0, colors[i])
    shade.addColorStop(0.42, 'transparent')
    shade.addColorStop(0.77, 'transparent')
    shade.addColorStop(0.94, '#160f0b')
    ctx.fillStyle = shade
    ctx.fillRect(0, 395, 1080, 890)
  } else ctx.drawImage(img, -126, 332, 1332, 886)
  ctx.fillStyle = room
    ? '#160f0b'
    : i > 6
      ? colors[i]
      : ['', '#301627', '#181438', '#06232b', '#23182f', '#101a37', '#241b2c'][i]
  ctx.fillRect(0, 1198, 1080, 152)
  ctx.textAlign = 'center'
  function write(t, y, font, color = '#fff6de') {
    ctx.font = font
    ctx.fillStyle = color
    ctx.fillText(t, 540, y, 980)
  }
  write(year + '   /   ' + tag, 138, 'bold 40px Inter, sans-serif', '#ffdb92')
  write(i ? title : 'My year in books', 310, '126px Georgia,serif')
  const r = data[year]
  write(
    i
      ? copy
      : count(r.books, 'book') +
          '    /    ' +
          runtime(r.seconds) +
          '    /    ' +
          count(r.days, 'day') +
          ' listening',
    410,
    '42px Inter, sans-serif',
  )
  const cover = pictures.get(year + '-' + i)
  if (cover) {
    const book = new Image()
    book.src = cover
    await book.decode()
    const scale = Math.min(610 / book.width, 670 / book.height)
    const w = book.width * scale,
      h = book.height * scale
    ctx.drawImage(book, 540 - w / 2, 833 - h / 2, w, h)
  }
  await wordmark(ctx, 1293, 48)
  if (!i) {
    let choices = [
      ['Top author', r.author?.name],
      ['Top narrator', r.narrator?.name],
      ['Average length', r.timed && runtime(r.lengths[2])],
      ['Longest streak', r.streak && count(r.streak, 'day')],
      ['Biggest day', r.peak && runtime(r.peak.seconds)],
    ].filter(([, v]) => v)
    let form = document.createElement('div')
    form.className = 'options'
    form.innerHTML =
      '<b>Include up to two highlights</b>' +
      choices
        .map(
          ([label], k) =>
            '<label><input type="checkbox" ' + (k < 2 ? 'checked' : '') + '>' + label + '</label>',
        )
        .join('')
    if (choices.length) preview.after(form)
    let base = ctx.getImageData(0, 0, 1080, 1350)
    function compose() {
      ctx.putImageData(base, 0, 0)
      let selected = choices.filter((_, k) => form.querySelectorAll('input')[k]?.checked)
      form
        .querySelectorAll('input')
        .forEach((el) => (el.disabled = !el.checked && selected.length >= 2))
      selected.forEach(([label, value], k) => {
        let x = selected.length === 1 ? 540 : 280 + k * 520
        ctx.fillStyle = '#140c08bf'
        ctx.fillRect(x - 245, 1020, 490, 157)
        ctx.fillStyle = '#ffdb92'
        ctx.font = 'bold 32px Inter,sans-serif'
        ctx.fillText(label, x, 1073)
        ctx.fillStyle = '#fff6de'
        ctx.font = '48px Georgia,serif'
        ctx.fillText(value, x, 1141, 455)
      })
    }
    form.onchange = compose
    compose()
  }
  preview.replaceChildren(canvas)
  if (window.ReactNativeWebView) {
    footer.innerHTML = button('send', 'share', 'Share image', 'primary')
    footer.querySelector('button').onclick = () => notify({ type: 'png', src: canvas.toDataURL() })
    return
  }
  const snapshot = () => new Promise((r) => canvas.toBlob(r)),
    asFile = (b) => new File([b], name, { type: 'image/png' }),
    file = asFile(await snapshot())
  let native = navigator.canShare?.({ files: [file] })
  footer.innerHTML =
    button('download', 'download', 'Save PNG', 'primary') +
    (native
      ? button('send', 'share', 'Share')
      : navigator.clipboard?.write && window.ClipboardItem
        ? button('copy', 'copy', 'Copy image')
        : '')
  footer.onclick = async (e) => {
    let a = e.target.closest('button')?.dataset.act
    try {
      if (a === 'download') {
        let link = document.createElement('a')
        link.href = canvas.toDataURL()
        link.download = name
        link.click()
      }
      if (a === 'send') await navigator.share({ files: [asFile(await snapshot())] })
      if (a === 'copy') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': await snapshot() })])
        output.textContent = 'Image copied'
      }
    } catch (err) {
      if (err.name !== 'AbortError') output.textContent = 'Use Save PNG to share this image.'
    }
  }
}
