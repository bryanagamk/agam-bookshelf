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
/** Between attempts to get what has failed, for as long as something is missing. Then the last one. */
export const RECOVERY_DELAYS_MS = [5000, 10_000, 20_000, 40_000, 60_000]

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

/** The same PDF as at `src`, on this device. */
export interface LocalFile {
  size: number
  /** `end` is exclusive. Rejects when that part is missing; it is then downloaded. */
  read: (begin: number, end: number) => Promise<Uint8Array<ArrayBuffer>>
}

export interface OpenOptions {
  signal: AbortSignal
  local?: LocalFile | null
  /** Only for servers without Range support, where the whole file is downloaded first. */
  onProgress: (percent: number) => void
  /** A range could not be downloaded; pages depending on it wait until a later attempt succeeds. */
  onRangeError: (error: unknown) => void
  /** Everything that had failed has arrived after all. */
  onRangesRecovered: () => void
}

export async function openPdf(
  pdfjs: PdfjsModule,
  src: string,
  { signal, local, onProgress, onRangeError, onRangesRecovered }: OpenOptions,
): Promise<PDFDocumentLoadingTask> {
  const localStart = await local?.read(0, Math.min(CHUNK_SIZE, local.size)).catch(() => null)
  const first = await withRetry(signal, async () => {
    if (local && localStart) return { data: localStart, total: local.size }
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
  const fetchRange = async (begin: number, end: number) => {
    const stored = await local?.read(begin, end).catch(() => null)
    if (stored) return stored
    const response = await request(src, signal, `bytes=${begin}-${end - 1}`)
    const data = new Uint8Array(await response.arrayBuffer())
    if (data.byteLength !== end - begin) throw new Error('Unexpected range length')
    return data
  }
  const recovery = recoverRanges(signal, onRangesRecovered, async (begin, end) => {
    try {
      const data = await fetchRange(begin, end)
      if (!signal.aborted) transport.onDataRange(begin, data)
    } catch (error) {
      if (!signal.aborted) onRangeError(error)
      throw error
    }
  })
  transport.requestDataRange = (begin: number, end: number) => {
    withRetry(signal, () => fetchRange(begin, end)).then(
      (data) => {
        if (!signal.aborted) transport.onDataRange(begin, data)
      },
      (error: unknown) => {
        if (signal.aborted) return
        recovery.add(begin, end, error)
        onRangeError(error)
      },
    )
  }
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

/**
 * Keeps trying to get the ranges that have failed; pdf.js does not ask for them again. One at a
 * time, so that a connection that is still bad costs a single request per attempt. Goes on after a
 * delay, when the tab is shown and when the browser is online, but not while nobody is looking.
 */
function recoverRanges(
  signal: AbortSignal,
  onRecovered: () => void,
  load: (begin: number, end: number) => Promise<void>,
) {
  /** End of each range by its first byte. */
  const failed = new Map<number, number>()
  let attempts = 0
  let running = false
  /** The server will answer the same next time, e.g. because the session has ended. */
  let refused = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const isHidden = () => globalThis.document?.visibilityState === 'hidden'

  const schedule = () => {
    if (timer !== undefined || running || refused || failed.size === 0 || signal.aborted) return
    const delay = RECOVERY_DELAYS_MS[Math.min(attempts, RECOVERY_DELAYS_MS.length - 1)]
    timer = setTimeout(() => void run(), delay)
  }
  const run = async () => {
    clearTimeout(timer)
    timer = undefined
    if (running || isHidden()) return // `visibilitychange` goes on
    running = true
    attempts++
    try {
      // Also reaches ranges that fail meanwhile.
      for (const [begin, end] of failed) {
        await load(begin, end)
        if (signal.aborted) return
        failed.delete(begin)
        attempts = 0
        refused = false
        if (failed.size === 0) onRecovered()
        if (isHidden()) return
      }
    } catch (error) {
      refused = !isTemporary(error)
    } finally {
      running = false
      schedule()
    }
  }
  /** Something has changed, so it may work now. */
  const retryNow = () => {
    if (failed.size === 0 || running) return
    attempts = 0
    void run()
  }
  // A refusal can come from the network as well, such as the login page of a hotspot.
  globalThis.addEventListener?.('online', retryNow, { signal })
  globalThis.document?.addEventListener(
    'visibilitychange',
    () => {
      if (!isHidden() && !refused) retryNow()
    },
    { signal },
  )
  signal.addEventListener('abort', () => clearTimeout(timer))

  return {
    add: (begin: number, end: number, error: unknown) => {
      failed.set(begin, end)
      refused ||= !isTemporary(error)
      schedule()
    },
  }
}
