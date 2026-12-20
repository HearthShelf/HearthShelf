// Draws a listening recap (week / month / year) as a 1080x1350 share image.
// Kept in step with HearthShelf-WebApp's copy of this file.

import { recapHeadline, type ListeningRecap } from '@hearthshelf/core'

export const RECAP_WIDTH = 1080
export const RECAP_HEIGHT = 1350

const BG_TOP = '#2a2520'
const BG_BOTTOM = '#14110e'
const EMBER = '#e0894a'
const TEXT = '#f4f1ea'
const MUTED = 'rgba(244, 241, 234, 0.62)'
const PANEL = 'rgba(244, 241, 234, 0.07)'
const HEARTH = '#bd863f'
const SHELF = '#f0e6d6'
const SERIF = "'Libre Baskerville', Georgia, 'Times New Roman', serif"
const SANS = "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"

export type CoverLoader = (itemId: string) => Promise<CanvasImageSource | null>

const KIND_TITLE: Record<ListeningRecap['period']['kind'], string> = {
  year: 'My year in listening',
  month: 'My month in listening',
  week: 'My week in listening',
}

function dayLabel(key: string): string {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function hm(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

export type RecapTileKey = 'books' | 'days' | 'streak' | 'month' | 'weekday' | 'biggest'

export interface RecapTile {
  key: RecapTileKey
  label: string
  value: string
}

/** Every stat tile this recap can show, in their default order. */
export function recapTiles(recap: ListeningRecap): RecapTile[] {
  const tiles: RecapTile[] = [
    { key: 'books', label: 'Books finished', value: String(recap.booksFinished) },
    { key: 'days', label: 'Days listened', value: String(recap.activeDays) },
    {
      key: 'streak',
      label: 'Longest streak',
      value: `${recap.longestStreak} ${recap.longestStreak === 1 ? 'day' : 'days'}`,
    },
  ]
  if (recap.busiestMonth) tiles.push({ key: 'month', label: 'Busiest month', value: recap.busiestMonth })
  if (recap.favouriteWeekday)
    tiles.push({ key: 'weekday', label: 'Favourite day', value: recap.favouriteWeekday })
  if (recap.biggestDay)
    tiles.push({
      key: 'biggest',
      label: `Biggest day (${dayLabel(recap.biggestDay.date)})`,
      value: hm(recap.biggestDay.seconds),
    })
  return tiles
}

export const MAX_RECAP_TILES = 4

export interface RecapCardOptions {
  /** Tiles to draw, up to four. Defaults to the first four available. */
  tiles?: RecapTileKey[]
  /** Draw the covers of books finished in the period. Default true. */
  covers?: boolean
}

let flame: Promise<HTMLImageElement | null> | null = null
function loadFlame() {
  flame ??= new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = '/flame.png'
  })
  return flame
}

/** The HearthShelf lockup (flame + two-tone wordmark), centred on `cx`. */
async function drawWordmark(ctx: CanvasRenderingContext2D, cx: number, baseline: number, size: number) {
  await Promise.all([
    document.fonts?.load(`400 ${size}px 'Libre Baskerville'`),
    document.fonts?.load(`700 ${size}px 'Libre Baskerville'`),
  ]).catch(() => {})
  const logo = await loadFlame()
  const markH = size * 1.25
  const markW = logo ? (markH * logo.naturalWidth) / logo.naturalHeight : 0
  const gap = logo ? size * 0.32 : 0
  ctx.save()
  ctx.textAlign = 'left'
  ctx.font = `400 ${size}px ${SERIF}`
  const a = ctx.measureText('Hearth').width
  ctx.font = `700 ${size}px ${SERIF}`
  const b = ctx.measureText('Shelf').width
  let x = cx - (markW + gap + a + b) / 2
  if (logo) ctx.drawImage(logo, x, baseline - size * 0.98, markW, markH)
  x += markW + gap
  ctx.font = `400 ${size}px ${SERIF}`
  ctx.fillStyle = HEARTH
  ctx.fillText('Hearth', x, baseline)
  ctx.font = `700 ${size}px ${SERIF}`
  ctx.fillStyle = SHELF
  ctx.fillText('Shelf', x + a, baseline)
  ctx.restore()
}

export async function drawRecapCard(
  canvas: HTMLCanvasElement,
  recap: ListeningRecap,
  loadCover: CoverLoader,
  options: RecapCardOptions = {},
): Promise<void> {
  canvas.width = RECAP_WIDTH
  canvas.height = RECAP_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  await document.fonts?.ready

  const bg = ctx.createLinearGradient(0, 0, 0, RECAP_HEIGHT)
  bg.addColorStop(0, BG_TOP)
  bg.addColorStop(1, BG_BOTTOM)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, RECAP_WIDTH, RECAP_HEIGHT)
  const glow = ctx.createRadialGradient(RECAP_WIDTH * 0.85, 120, 0, RECAP_WIDTH * 0.85, 120, 620)
  glow.addColorStop(0, 'rgba(224, 137, 74, 0.28)')
  glow.addColorStop(1, 'rgba(224, 137, 74, 0)')
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, RECAP_WIDTH, RECAP_HEIGHT)

  const pad = 84
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = EMBER
  ctx.font = `600 30px ${SANS}`
  ctx.fillText(KIND_TITLE[recap.period.kind].toUpperCase(), pad, 150)
  ctx.fillStyle = TEXT
  ctx.font = `700 92px ${SERIF}`
  ctx.fillText(recap.period.label, pad, 260)

  const head = recapHeadline(recap.seconds)
  ctx.font = `700 210px ${SERIF}`
  ctx.fillStyle = TEXT
  ctx.fillText(head.value, pad, 500)
  const valueWidth = ctx.measureText(head.value).width
  ctx.font = `500 54px ${SANS}`
  ctx.fillStyle = MUTED
  ctx.fillText(`${head.unit} listened`, pad + valueWidth + 28, 500)

  const all = recapTiles(recap)
  const tiles = (
    options.tiles ? all.filter((t) => options.tiles!.includes(t.key)) : all
  ).slice(0, MAX_RECAP_TILES)
  const gap = 24
  const tileW = (RECAP_WIDTH - pad * 2 - gap) / 2
  const tileH = 150
  tiles.forEach((t, i) => {
    const wide = tiles.length % 2 === 1 && i === tiles.length - 1
    const x = pad + (i % 2) * (tileW + gap)
    const w = wide ? RECAP_WIDTH - pad * 2 : tileW
    const y = 570 + Math.floor(i / 2) * (tileH + gap)
    ctx.fillStyle = PANEL
    roundRect(ctx, x, y, w, tileH, 26)
    ctx.fill()
    ctx.fillStyle = MUTED
    ctx.font = `500 28px ${SANS}`
    ctx.fillText(t.label, x + 32, y + 52, w - 64)
    ctx.fillStyle = TEXT
    ctx.font = `700 54px ${SERIF}`
    ctx.fillText(t.value, x + 32, y + 118, w - 64)
  })

  let y = 570 + Math.ceil(tiles.length / 2) * (tileH + gap) + 16

  const ids = options.covers === false ? [] : recap.finishedItemIds.slice(0, 5)
  if (ids.length) {
    y += 24
    ctx.fillStyle = TEXT
    ctx.font = `600 30px ${SANS}`
    ctx.fillText(recap.period.kind === 'week' ? 'Finished this week' : 'Recently finished', pad, y)
    y += 28
    const size = (RECAP_WIDTH - pad * 2 - gap * 4) / 5
    const covers = await Promise.all(ids.map((id) => loadCover(id).catch(() => null)))
    covers.forEach((img, i) => {
      const x = pad + i * (size + gap)
      ctx.save()
      roundRect(ctx, x, y, size, size, 16)
      ctx.clip()
      if (img) ctx.drawImage(img, x, y, size, size)
      else {
        ctx.fillStyle = PANEL
        ctx.fillRect(x, y, size, size)
      }
      ctx.restore()
    })
  }

  await drawWordmark(ctx, RECAP_WIDTH / 2, RECAP_HEIGHT - 72, 44)
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'))
}
