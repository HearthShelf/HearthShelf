import { useState } from 'react'
import { deleteLibraryFile, itemFileDownloadUrl, batchScanItems } from '@/api/libraries'
import type { ABSLibraryItemDetail } from '@/api/types'
import { Icon } from '@/components/common/Icon'
import { formatBytes } from '@/lib/bytes'

interface ItemEbookFilesProps {
  item: ABSLibraryItemDetail
  onChanged: () => void
}

/** The ebooks in a book's folder: download one, or delete one that does not belong. */
export function ItemEbookFiles({ item, onChanged }: ItemEbookFilesProps) {
  const [deleting, setDeleting] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const files = (item.libraryFiles ?? []).filter((f) => f.fileType === 'ebook')
  const inUse = item.media.ebookFile?.ino
  if (!files.length) return null

  const remove = async (ino: string, name: string) => {
    if (!window.confirm(`Delete "${name}"? The file is removed from disk.`)) return
    setDeleting(ino)
    setError(null)
    try {
      await deleteLibraryFile(item.id, ino)
      // AudiobookShelf does not turn to another ebook in the folder by itself.
      if (ino === inUse && files.length > 1) await batchScanItems([item.id]).catch(() => {})
      onChanged()
    } catch {
      setError(`Could not delete "${name}". Your account needs permission to delete.`)
    } finally {
      setDeleting(null)
    }
  }

  return (
    <div className="tbl-wrap" style={{ marginTop: 'var(--s4)' }}>
      <table className="tbl">
        <thead>
          <tr>
            <th>Ebook</th>
            <th>Size</th>
            <th style={{ textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {files.map((f) => {
            const url = itemFileDownloadUrl(item.id, f.ino)
            return (
              <tr key={f.ino}>
                <td style={{ fontWeight: 600 }}>
                  {f.metadata.filename}
                  {files.length > 1 && f.ino === inUse && (
                    <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> (in use)</span>
                  )}
                </td>
                <td className="mono">{formatBytes(f.metadata.size)}</td>
                <td>
                  <div className="t-actions">
                    <a
                      className="tbl-icon"
                      title="Download file"
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Icon name="download" />
                    </a>
                    <button
                      className="tbl-icon"
                      title="Delete file"
                      disabled={deleting === f.ino}
                      onClick={() => void remove(f.ino, f.metadata.filename)}
                    >
                      <Icon name="delete" />
                    </button>
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {error && (
        <div className="rr-err" style={{ marginTop: 'var(--s3)' }}>
          <Icon name="error" fill /> {error}
        </div>
      )}
    </div>
  )
}
