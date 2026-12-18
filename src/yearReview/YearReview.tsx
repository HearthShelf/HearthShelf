import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import hearth from './hearth.webp'
import { loadYears, useReviewTarget, cover } from './server'
import { reviewDocument } from './document'
import type { ReviewYear } from './model'

async function imageUrl(response: Response) {
  if (!response.ok) throw Error('Image unavailable')
  const bitmap = await createImageBitmap(await response.blob())
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.9)
}

type Target = NonNullable<ReturnType<typeof useReviewTarget>>

function Reader({ target, close }: { target: Target; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const channel = useRef<MessageChannel | null>(null)
  const [html, setHtml] = useState('')
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let live = true
    const sent = new Set<number>()
    let rows: ReviewYear[] = []
    async function deliver(row: ReviewYear) {
      if (sent.has(row.year)) return
      sent.add(row.year)
      for (const id of new Set(Object.values(row.covers))) {
        if (!live) return
        try {
          const src = await imageUrl(await cover(target, id))
          for (const [kind, item] of Object.entries(row.covers)) {
            if (live && item === id)
              channel.current?.port1.postMessage({ type: 'cover', kind, year: row.year, src })
          }
        } catch {
          continue
        }
      }
    }
    function receive(event: MessageEvent) {
      if (event.data?.type === 'exit') {
        dialog.current?.close()
        return
      }
      if (event.data?.type !== 'opened') return
      const row = rows.find((r) => r.year === event.data.year)
      if (row) void deliver(row)
    }
    const bridge = new MessageChannel()
    channel.current = bridge
    bridge.port1.onmessage = receive
    setFailed(false)
    setHtml('')
    Promise.all([loadYears(target), fetch(hearth).then(imageUrl)])
      .then(([years, image]) => {
        if (!live) return
        rows = years
        setHtml(reviewDocument(years, image, false))
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
      bridge.port1.close()
    }
  }, [target, retry])
  return createPortal(
    <dialog
      aria-label="Year in review"
      ref={dialog}
      onClose={(e) => {
        if (!e.currentTarget.open) close()
      }}
      style={{
        width: '100vw',
        height: '100dvh',
        maxWidth: '100%',
        maxHeight: '100%',
        padding: 0,
        border: 0,
        background: '#0b1019',
        color: '#fff4dc',
      }}
    >
      <div
        style={{
          height: 44,
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'center',
          paddingRight: '5%',
        }}
      >
        <button onClick={close} style={{ color: '#ffda95', padding: 10 }}>
          Close review
        </button>
      </div>
      {failed ? (
        <button onClick={() => setRetry((n) => n + 1)}>
          Could not load your review. Try again
        </button>
      ) : html ? (
        <iframe
          title="Your year in books"
          onLoad={(e) => {
            const port = channel.current?.port2
            if (port) e.currentTarget.contentWindow?.postMessage('review-ready', '*', [port])
          }}
          sandbox="allow-scripts allow-downloads"
          srcDoc={html}
          style={{ display: 'block', border: 0, width: '100%', height: 'calc(100% - 44px)' }}
        />
      ) : (
        <p role="status">Loading your year in books…</p>
      )}
    </dialog>,
    document.body,
  )
}

export function YearReview() {
  const target = useReviewTarget()
  const [open, setOpen] = useState(false)
  if (!target) return null
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          width: '100%',
          padding: '16px 20px',
          background:
            'linear-gradient(90deg,#180e09d9,#180e0966),url(' + hearth + ') center 54% / cover',
          color: '#ffe3ad',
          borderRadius: 14,
          fontSize: 17,
          fontWeight: 600,
          marginBlock: 12,
        }}
      >
        <span>Year in review</span>
        <span>View ›</span>
      </button>
      {open && <Reader target={target} close={() => setOpen(false)} />}
    </>
  )
}
