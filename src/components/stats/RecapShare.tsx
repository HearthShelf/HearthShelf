import { useEffect, useMemo, useRef, useState } from 'react'
import { buildRecap, finishedFromProgress, recapPeriod, type RecapKind } from '@hearthshelf/core'
import { canvasToBlob, drawRecapCard, type CoverLoader } from '@/lib/recapCard'

interface Props {
  /** ABS per-day seconds (`/api/me/listening-stats` `days`). */
  days: Record<string, number>
  /** `/api/me` media progress, for books finished in the period. */
  progress: Parameters<typeof finishedFromProgress>[0]
  loadCover: CoverLoader
}

const KINDS: Array<{ kind: RecapKind; label: string }> = [
  { kind: 'week', label: 'Week' },
  { kind: 'month', label: 'Month' },
  { kind: 'year', label: 'Year' },
]

// Share card for a week, month or year of listening: a preview plus Share and
// Save image. December defaults to the year.
export function RecapShare({ days, progress, loadCover }: Props) {
  const [kind, setKind] = useState<RecapKind>(() => (new Date().getMonth() === 11 ? 'year' : 'month'))
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const recap = useMemo(
    () => buildRecap(days, finishedFromProgress(progress), recapPeriod(kind, new Date())),
    [days, progress, kind],
  )

  useEffect(() => {
    let cancelled = false
    const canvas = canvasRef.current ?? document.createElement('canvas')
    canvasRef.current = canvas
    void drawRecapCard(canvas, recap, loadCover).then(() => {
      if (!cancelled) setPreview(canvas.toDataURL('image/png'))
    })
    return () => {
      cancelled = true
    }
  }, [recap, loadCover])

  const fileName = `hearthshelf-${recap.period.kind}-${recap.period.label.replace(/\s+/g, '-').toLowerCase()}.png`

  const save = async () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const blob = await canvasToBlob(canvas)
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const share = async () => {
    const canvas = canvasRef.current
    if (!canvas) return
    setBusy(true)
    try {
      const blob = await canvasToBlob(canvas)
      if (!blob) return
      const file = new File([blob], fileName, { type: 'image/png' })
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'My listening' }).catch(() => {})
      } else {
        await save()
      }
    } finally {
      setBusy(false)
    }
  }

  const canShareFiles = typeof navigator !== 'undefined' && typeof navigator.canShare === 'function'

  return (
    <div
      style={{
        padding: 18,
        display: 'grid',
        gap: 14,
        borderRadius: 14,
        background: 'var(--fill)',
      }}
    >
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
      {preview ? (
        <img
          src={preview}
          alt={`Listening recap for ${recap.period.label}`}
          style={{ width: '100%', maxWidth: 360, borderRadius: 12, justifySelf: 'center' }}
        />
      ) : (
        <div style={{ aspectRatio: '1080 / 1350', maxWidth: 360, width: '100%', justifySelf: 'center' }} />
      )}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
        {canShareFiles && (
          <button className="btn-sm btn-primary" disabled={busy || !preview} onClick={() => void share()}>
            Share
          </button>
        )}
        <button className="btn-sm btn-ghost" disabled={!preview} onClick={() => void save()}>
          Save image
        </button>
      </div>
    </div>
  )
}
