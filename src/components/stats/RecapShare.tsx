import { useEffect, useMemo, useRef, useState } from 'react'
import { buildRecap, recapPeriod, type RecapFinishedBook, type RecapKind } from '@hearthshelf/core'
import { Icon } from '@/components/common/Icon'
import {
  MAX_RECAP_TILES,
  canvasToBlob,
  drawRecapCard,
  recapTiles,
  type CoverLoader,
  type RecapTileKey,
} from '@/lib/recapCard'

interface Props {
  /** ABS per-day seconds (`/api/me/listening-stats` `days`). */
  days: Record<string, number>
  /** Finish dates (`finishedFromProgress` over `/api/me` media progress). */
  finished: RecapFinishedBook[]
  loadCover: CoverLoader
}

const KINDS: Array<{ kind: RecapKind; label: string }> = [
  { kind: 'week', label: 'Week' },
  { kind: 'month', label: 'Month' },
  { kind: 'year', label: 'Year' },
]

/** The stats page's one Share button; the card is built in its dialog. */
export function RecapShareButton(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="btn-sm btn-primary" onClick={() => setOpen(true)}>
        <Icon name="ios_share" />
        Share
      </button>
      {open && <RecapShareDialog {...props} onClose={() => setOpen(false)} />}
    </>
  )
}

// December defaults to the year.
function RecapShareDialog({ days, finished, loadCover, onClose }: Props & { onClose: () => void }) {
  const [kind, setKind] = useState<RecapKind>(() => (new Date().getMonth() === 11 ? 'year' : 'month'))
  const [picked, setPicked] = useState<RecapTileKey[] | null>(null)
  const [covers, setCovers] = useState(true)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const recap = useMemo(
    () => buildRecap(days, finished, recapPeriod(kind, new Date())),
    [days, finished, kind],
  )
  const available = useMemo(() => recapTiles(recap), [recap])
  const tiles = useMemo(
    () =>
      (picked ?? available.slice(0, MAX_RECAP_TILES).map((t) => t.key)).filter((k) =>
        available.some((t) => t.key === k),
      ),
    [picked, available],
  )
  const hasCovers = recap.finishedItemIds.length > 0

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    const canvas = canvasRef.current ?? document.createElement('canvas')
    canvasRef.current = canvas
    void drawRecapCard(canvas, recap, loadCover, { tiles, covers }).then(() => {
      if (!cancelled) setPreview(canvas.toDataURL('image/png'))
    })
    return () => {
      cancelled = true
    }
  }, [recap, loadCover, tiles, covers])

  const fileName = `hearthshelf-${recap.period.kind}-${recap.period.label.replace(/\s+/g, '-').toLowerCase()}.png`
  const blob = async () => (canvasRef.current ? canvasToBlob(canvasRef.current) : null)

  const toggle = (key: RecapTileKey) => {
    setPicked(tiles.includes(key) ? tiles.filter((k) => k !== key) : [...tiles, key])
  }

  const save = async () => {
    const b = await blob()
    if (!b) return
    const url = URL.createObjectURL(b)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const share = async () => {
    const b = await blob()
    if (!b) return
    await navigator.share({ files: [new File([b], fileName, { type: 'image/png' })] }).catch((err) => {
      if (err?.name !== 'AbortError') setNote('Use Save PNG to share this image.')
    })
  }
  const copy = async () => {
    const b = await blob()
    if (!b) return
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })])
      setNote('Image copied')
    } catch {
      setNote('Use Save PNG to share this image.')
    }
  }

  const canShare =
    typeof navigator !== 'undefined' &&
    !!navigator.canShare?.({ files: [new File([], 'x.png', { type: 'image/png' })] })
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.write && 'ClipboardItem' in window

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recap-share-title"
    >
      <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" onClick={onClose} />
      <div
        className="relative w-full max-w-3xl overflow-y-auto rounded-xl border border-border bg-card p-6 shadow-xl"
        style={{ maxHeight: 'calc(100dvh - 32px)' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <h2 id="recap-share-title" className="t-h2" style={{ marginRight: 'auto' }}>
            Share your listening
          </h2>
          <button className="btn-sm btn-ghost" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 260px', maxWidth: 340, justifySelf: 'center', margin: '0 auto' }}>
            {preview ? (
              <img
                src={preview}
                alt={`Listening recap for ${recap.period.label}`}
                style={{ width: '100%', borderRadius: 12, display: 'block' }}
              />
            ) : (
              <div style={{ aspectRatio: '1080 / 1350', width: '100%', borderRadius: 12, background: 'var(--c-high)' }} />
            )}
          </div>
          <div style={{ flex: '1 1 240px', display: 'grid', gap: 18, alignContent: 'start' }}>
            <div style={{ display: 'grid', gap: 8 }}>
              <div className="eyebrow">Period</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {KINDS.map((k) => (
                  <button
                    key={k.kind}
                    className={'pill' + (kind === k.kind ? ' on' : '')}
                    onClick={() => setKind(k.kind)}
                  >
                    {k.label}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              <div className="eyebrow">Include up to {MAX_RECAP_TILES} stats</div>
              {available.map((t) => {
                const on = tiles.includes(t.key)
                return (
                  <label key={t.key} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14 }}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!on && tiles.length >= MAX_RECAP_TILES}
                      onChange={() => toggle(t.key)}
                    />
                    <span style={{ marginRight: 'auto' }}>{t.label}</span>
                    <span style={{ color: 'var(--text-muted)' }}>{t.value}</span>
                  </label>
                )
              })}
              <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14, marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={covers && hasCovers}
                  disabled={!hasCovers}
                  onChange={(e) => setCovers(e.target.checked)}
                />
                Covers of books I finished
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn-sm btn-primary" disabled={!preview} onClick={() => void save()}>
                <Icon name="download" />
                Save PNG
              </button>
              {canShare ? (
                <button className="btn-sm btn-ghost" disabled={!preview} onClick={() => void share()}>
                  <Icon name="ios_share" />
                  Share
                </button>
              ) : (
                canCopy && (
                  <button className="btn-sm btn-ghost" disabled={!preview} onClick={() => void copy()}>
                    <Icon name="content_copy" />
                    Copy image
                  </button>
                )
              )}
            </div>
            {note && (
              <div role="status" style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                {note}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
