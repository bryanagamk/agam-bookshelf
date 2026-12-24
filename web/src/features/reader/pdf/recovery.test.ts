import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PdfjsModule } from './pdfjs'
import { CHUNK_SIZE, HttpError, openPdf, RECOVERY_DELAYS_MS } from './source'

const RANGES = 6
let requests: string[]
/** Null: the connection fails. */
let answer: () => number | null
let visibility: DocumentVisibilityState
let controller: AbortController

const onRangeError = vi.fn()
const onRangesRecovered = vi.fn()
const onDataRange = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  requests = []
  answer = () => 206
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.stubGlobal('fetch', async (src: string, { headers, signal }: RequestInit) => {
    signal?.throwIfAborted()
    const range = (headers as Record<string, string>).Range
    requests.push(`${src} ${range}`)
    const status = answer()
    if (status === null) throw new TypeError('Failed to fetch')
    if (status !== 206) return new Response(null, { status })
    const [, from, to] = /(\d+)-(\d+)/.exec(range)!.map(Number)
    return new Response(new Uint8Array(to - from + 1), {
      status,
      headers: { 'Content-Range': `bytes ${from}-${to}/${CHUNK_SIZE * (RANGES + 1)}` },
    })
  })
})
afterEach(() => {
  controller.abort()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

/** Opens a document of which all ranges but the first one have failed, each after three attempts. */
async function openIncomplete(failure: number | null) {
  let ask: (begin: number, end: number) => void = () => {}
  class PDFDataRangeTransport {
    onDataRange = onDataRange
    requestDataRange = ask
  }
  const pdfjs = {
    PDFDataRangeTransport,
    getDocument: ({ range }: { range: PDFDataRangeTransport }) => {
      ask = (begin, end) => range.requestDataRange(begin, end)
    },
  }
  controller = new AbortController()
  const { signal } = controller
  const events = { onProgress: () => {}, onRangeError, onRangesRecovered }
  await openPdf(pdfjs as unknown as PdfjsModule, '/file', { signal, ...events })
  answer = () => failure
  for (let n = 1; n <= RANGES; n++) ask(n * CHUNK_SIZE, (n + 1) * CHUNK_SIZE)
  await vi.advanceTimersByTimeAsync(2000)
  expect(onRangeError).toHaveBeenCalledTimes(RANGES)
  requests = []
}
const show = (state: DocumentVisibilityState) => {
  visibility = state
  document.dispatchEvent(new Event('visibilitychange'))
}
const settle = () => vi.advanceTimersByTimeAsync(0)
const HOUR = 3_600_000

it('tries again by itself, with one request at a time and longer and longer pauses', async () => {
  await openIncomplete(null)
  for (const [index, delay] of RECOVERY_DELAYS_MS.entries()) {
    await vi.advanceTimersByTimeAsync(delay - 2001)
    expect(requests).toHaveLength(index)
    await vi.advanceTimersByTimeAsync(2001)
    expect(requests).toHaveLength(index + 1)
  }
  await vi.advanceTimersByTimeAsync(10 * RECOVERY_DELAYS_MS.at(-1)!)
  expect(requests).toHaveLength(RECOVERY_DELAYS_MS.length + 10)
  expect(onRangesRecovered).not.toHaveBeenCalled()

  answer = () => 206
  await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS.at(-1)!)
  expect(onDataRange).toHaveBeenCalledTimes(RANGES)
  expect(onRangesRecovered).toHaveBeenCalledOnce()
  // Through our API every time: only that gives a presigned URL that has not expired.
  expect(requests.every((request) => request.startsWith('/file bytes='))).toBe(true)
  requests = []
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(requests).toEqual([])
})

it('waits while the tab is hidden and goes on once it is shown', async () => {
  await openIncomplete(503)
  show('hidden')
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(requests).toEqual([])
  show('visible')
  await settle()
  expect(requests).toHaveLength(1)
  answer = () => 206
  show('visible')
  await settle()
  expect(onRangesRecovered).toHaveBeenCalledOnce()
})

it('goes on when the connection still fails after the browser says it is online', async () => {
  await openIncomplete(null)
  window.dispatchEvent(new Event('online'))
  await settle()
  expect(requests).toHaveLength(1)
  answer = () => 206
  await vi.advanceTimersByTimeAsync(RECOVERY_DELAYS_MS[1])
  expect(onRangesRecovered).toHaveBeenCalledOnce()
})

it.each([401, 403, 404])('does not repeat what the server refuses with %i', async (status) => {
  await openIncomplete(status)
  await vi.advanceTimersByTimeAsync(HOUR)
  show('visible')
  await settle()
  expect(requests).toEqual([])
})

it('stops and reports it when the session ends meanwhile', async () => {
  await openIncomplete(503)
  answer = () => 401
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(requests).toHaveLength(1)
  expect(onRangeError).toHaveBeenLastCalledWith(new HttpError(401))
})

it('stops when the document closes', async () => {
  await openIncomplete(503)
  controller.abort()
  await vi.advanceTimersByTimeAsync(HOUR)
  show('visible')
  window.dispatchEvent(new Event('online'))
  await settle()
  expect(requests).toEqual([])
})
