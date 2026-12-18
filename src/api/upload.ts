import { useAuthStore } from '@/store/authStore'

// Accepted file extensions, mirroring ABS's SupportedFileTypes (constants.js).
// Audio + ebook + the metadata/image/info/text sidecars ABS keeps alongside an
// item. The server ultimately decides what it keeps; this just drives the file
// picker's `accept` filter and the client-side "ignored files" hint.
export const SUPPORTED_AUDIO = [
  'm4b',
  'mp3',
  'm4a',
  'flac',
  'opus',
  'ogg',
  'oga',
  'mp4',
  'aac',
  'wma',
  'aiff',
  'aif',
  'wav',
  'webm',
  'webma',
  'mka',
  'awb',
  'caf',
  'mpeg',
  'mpg',
]
export const SUPPORTED_EBOOK = ['epub', 'pdf', 'mobi', 'azw3', 'cbr', 'cbz']
export const SUPPORTED_IMAGE = ['png', 'jpg', 'jpeg', 'webp']
export const SUPPORTED_OTHER = ['nfo', 'txt', 'opf', 'abs', 'xml', 'json']

export type UploadFileKind = 'audio' | 'ebook' | 'image' | 'other'

export function fileExt(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

// Classify a file by extension. Returns null when ABS would ignore it entirely.
export function classifyFile(name: string): UploadFileKind | null {
  const ext = fileExt(name)
  if (!ext) return null
  if (SUPPORTED_AUDIO.includes(ext)) return 'audio'
  if (SUPPORTED_EBOOK.includes(ext)) return 'ebook'
  if (SUPPORTED_IMAGE.includes(ext)) return 'image'
  if (SUPPORTED_OTHER.includes(ext)) return 'other'
  return null
}

// `accept` string for <input type="file">. Books take audio + ebook; podcasts
// are audio-only. Sidecar (image/other) files ride along but aren't offered
// directly in the picker - matching the ABS uploader.
export function acceptFor(isPodcast: boolean): string {
  const exts = isPodcast ? SUPPORTED_AUDIO : [...SUPPORTED_AUDIO, ...SUPPORTED_EBOOK]
  return exts.map((e) => '.' + e).join(',')
}

export interface UploadItemPayload {
  libraryId: string
  folderId: string
  title: string
  author?: string | null
  series?: string | null
  isPodcast: boolean
  files: File[]
  /** Replace files that already exist in the book's folder (needs update and
   *  delete permission on the server). */
  overwrite?: boolean
}

// A failed upload, with the ABS conflict code when the server sent one
// (ABS 2.38+: UPLOAD_PATH_EXISTS, UPLOAD_LIBRARY_ITEM_EXISTS, ...).
export class UploadError extends Error {
  status: number
  code: string | null
  constructor(status: number, code: string | null, message: string) {
    super(message)
    this.name = 'UploadError'
    this.status = status
    this.code = code
  }
}

// Turn an upload failure into words a reader understands.
export function describeUploadError(status: number, body: string): UploadError {
  let code: string | null = null
  let detail = body
  try {
    const parsed = JSON.parse(body) as { code?: unknown; error?: unknown; libraryItemTitle?: unknown }
    if (typeof parsed.code === 'string') code = parsed.code
    if (typeof parsed.error === 'string') detail = parsed.error
    if (code === 'UPLOAD_LIBRARY_ITEM_EXISTS') {
      const title = typeof parsed.libraryItemTitle === 'string' ? parsed.libraryItemTitle : ''
      return new UploadError(
        status,
        code,
        title
          ? `This would go inside "${title}", which is already a book. Pick a different title or folder.`
          : 'This would go inside a book that is already in the library. Pick a different title or folder.',
      )
    }
  } catch {
    // plain-text body
  }
  if (code === 'UPLOAD_PATH_EXISTS' || (status === 409 && !code))
    return new UploadError(status, code || 'UPLOAD_PATH_EXISTS', 'Some of these files are already on the server.')
  if (code === 'UPLOAD_DUPLICATE_FILENAME')
    return new UploadError(status, code, 'Two of these files have the same name.')
  if (code === 'UPLOAD_FOLDER_NOT_WRITABLE')
    return new UploadError(status, code, 'The server cannot write to this library folder.')
  if (status === 403)
    return new UploadError(status, code, 'Your account is not allowed to add files to a book that already exists.')
  return new UploadError(status, code, detail || `Upload failed (${status})`)
}

// POST /api/upload (multipart). ABS reads files off `Object.values(req.files)`,
// so they're appended under numeric keys 0,1,2... exactly as the ABS web client
// does. `fetch` can't report upload progress, so this uses XHR for the byte
// callback; everything else (auth header, /abs-api prefix) matches absRequest.
export function uploadItem(
  payload: UploadItemPayload,
  onProgress?: (loaded: number, total: number) => void,
): Promise<void> {
  const token = useAuthStore.getState().token
  const form = new FormData()
  form.set('title', payload.title)
  if (!payload.isPodcast) {
    form.set('author', payload.author || '')
    form.set('series', payload.series || '')
  }
  form.set('library', payload.libraryId)
  form.set('folder', payload.folderId)
  if (payload.overwrite) form.set('overwrite', 'true')
  payload.files.forEach((file, i) => form.set(String(i), file))

  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/abs-api/api/upload')
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded, e.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(describeUploadError(xhr.status, xhr.responseText || ''))
    }
    xhr.onerror = () => reject(new Error('Network error during upload'))
    xhr.send(form)
  })
}
