import type { PDFDocumentLoadingTask, PDFDataRangeTransport } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { documentOptions, type PdfjsModule } from './pdfjs'

/**
 * Downloads for pdf.js. Its own network layer never retries: one range lost on a flaky connection
 * leaves the affected pages blank or loading forever, without an error. Here every range is retried
 * and a final failure is reported. It also opens with a Range request right away, instead of a full
 * download that is aborted as soon as the headers arrive.
 */

/** Every range costs one request to our API plus one to storage, so keep the chunks coarse. */
export const CHUNK_SIZE = 256 * 1024
const RETRY_DELAYS_MS = [500, 1500]

export class HttpError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.name = 'HttpError'
    this.status = status
  }
}

function isTemporary(error: unknown): boolean {
  return !(error instanceof HttpError) || error.status === 429 || error.status >= 500
}

/**
 * Asks our API again for every range: it checks the session and redirects to a fresh presigned
 * URL, so a reading session can outlive the 15 minutes a presigned URL is valid. Cookies go to our
 * own origin only (`same-origin`), never to storage.
 */
async function request(src: string, signal: AbortSignal, range?: string): Promise<Response> {
  const response = await fetch(src, {
    signal,
    credentials: 'same-origin',
    headers: range ? { Range: range } : {},
  })
  if (!response.ok) throw new HttpError(response.status)
  return response
}

async function withRetry<T>(signal: AbortSignal, attempt: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await attempt()
    } catch (error) {
      if (signal.aborted || !isTemporary(error)) throw error
      await new Promise((resolve) => setTimeout(resolve, delay))
      signal.throwIfAborted()
    }
  }
  return attempt()
}

async function readAll(response: Response, onProgress: (percent: number) => void) {
  const total = Number(response.headers.get('Content-Length'))
  if (!response.body || !total) return new Uint8Array(await response.arrayBuffer())
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let loaded = 0
  const reader = response.body.getReader()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.byteLength
    onProgress(Math.min(100, (loaded / total) * 100))
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

export interface OpenOptions {
  signal: AbortSignal
  /** Only for servers without Range support, where the whole file is downloaded first. */
  onProgress: (percent: number) => void
  /** A range could not be downloaded; pages depending on it wait until the browser is online again. */
  onRangeError: (error: unknown) => void
  /** Everything that had failed has arrived after all. */
  onRangesRecovered: () => void
}

export async function openPdf(
  pdfjs: PdfjsModule,
  src: string,
  { signal, onProgress, onRangeError, onRangesRecovered }: OpenOptions,
): Promise<PDFDocumentLoadingTask> {
  const first = await withRetry(signal, async () => {
    const response = await request(src, signal, `bytes=0-${CHUNK_SIZE - 1}`)
    const total = /\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1]
    if (response.status === 206 && total) {
      return { data: new Uint8Array(await response.arrayBuffer()), total: Number(total) }
    }
    // No Range support, or CORS hides Content-Range so the file size stays unknown.
    const full = response.status === 206 ? await request(src, signal) : response
    const data = await readAll(full, onProgress)
    return { data, total: data.byteLength }
  })
  signal.throwIfAborted()

  if (first.data.byteLength >= first.total) {
    return pdfjs.getDocument({ ...documentOptions(), data: first.data })
  }

  const transport: PDFDataRangeTransport = new pdfjs.PDFDataRangeTransport(first.total, first.data)
  /** Ranges that failed for good, by their first byte. pdf.js does not ask for them again. */
  const failed = new Map<number, { end: number; loading: boolean }>()
  const load = (begin: number, end: number) => {
    withRetry(signal, async () => {
      const response = await request(src, signal, `bytes=${begin}-${end - 1}`)
      const data = new Uint8Array(await response.arrayBuffer())
      if (data.byteLength !== end - begin) throw new Error('Unexpected range length')
      return data
    }).then(
      (data) => {
        if (signal.aborted) return
        transport.onDataRange(begin, data)
        if (failed.delete(begin) && failed.size === 0) onRangesRecovered()
      },
      (error: unknown) => {
        if (signal.aborted) return
        failed.set(begin, { end, loading: false })
        onRangeError(error)
      },
    )
  }
  transport.requestDataRange = load
  const loadFailed = () =>
    failed.forEach((range, begin) => {
      if (range.loading) return // pdf.js accepts the data of a range only once
      range.loading = true
      load(begin, range.end)
    })
  globalThis.addEventListener?.('online', loadFailed, { signal })
  return pdfjs.getDocument({
    ...documentOptions(),
    range: transport,
    rangeChunkSize: CHUNK_SIZE,
    // Fetch what is needed instead of the whole file in the background. This does not bound the
    // download: for a flat page tree pdf.js reads every page object on opening, and if those are
    // spread between the page contents, that is most of the file.
    disableStream: true,
    disableAutoFetch: true,
  })
}
