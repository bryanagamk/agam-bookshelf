// @vitest-environment node
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { toReaderError } from './errors'
import { loadPdfjs } from './pdfjs'
import { openPdf } from './source'

// Text extraction asks for a standard font. Without this, Vitest would first transform the ~190
// asset modules behind the lookup (most of the test's time), only for Node to fail to fetch the URL.
vi.mock('./pdfAssets', () => ({ pdfAssetUrl: () => undefined }))

/**
 * Like production: our API answers 302 to storage on another origin, which supports Range.
 * The PDF is a real 320-page fixture padded to 4 MB, so most of the file is never needed.
 */
const fixture = readFileSync(new URL('../../../../../testdata/pdf/large-320-pages.pdf', import.meta.url))
const startxref = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(fixture.toString('latin1'))![1]
const file = Buffer.concat([
  fixture,
  Buffer.from(`\n%${'x'.repeat(4 * 1024 * 1024)}\nstartxref\n${startxref}\n%%EOF\n`),
])

interface Hit {
  range: string | undefined
  status: number
  bytes: number
}
let hits: Hit[] = []
let apiHits = 0
let ranges = true
let failWith: (range: string | undefined) => number | null = () => null
let api: Server
let storage: Server
let src: string

const listen = (server: Server) =>
  new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })

beforeAll(async () => {
  storage = createServer((req, res) => {
    const range = ranges ? req.headers.range : undefined
    const failure = failWith(range)
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range ?? '') ?? []
    const body = from ? file.subarray(Number(from), Number(to) + 1) : file
    const status = failure ?? (from ? 206 : 200)
    hits.push({ range, status, bytes: failure ? 0 : body.length })
    if (failure) return res.writeHead(failure).end()
    const headers: Record<string, string | number> = { 'Content-Length': body.length }
    if (from) {
      headers['Content-Range'] = `bytes ${from}-${Number(from) + body.length - 1}/${file.length}`
    }
    res.writeHead(status, headers).end(body)
  })
  const storagePort = await listen(storage)
  api = createServer((_req, res) => {
    apiHits++
    res.writeHead(302, { Location: `http://127.0.0.1:${storagePort}/book.pdf?sig=${apiHits}` }).end()
  })
  src = `http://127.0.0.1:${await listen(api)}/api/books/1/file`

  // Compiling pdf.js and its worker takes seconds on a busy machine; keep that out of the tests.
  const pdfjs = await loadPdfjs()
  const warmUp = pdfjs.getDocument({ data: new Uint8Array(fixture) })
  await warmUp.promise
  await warmUp.destroy()
}, 60_000)
afterAll(() => {
  api.close()
  storage.close()
})
beforeEach(() => {
  hits = []
  apiHits = 0
  ranges = true
  failWith = () => null
})

async function open(
  onRangeError: (error: unknown) => void = () => {},
  onProgress = vi.fn(),
  onRangesRecovered = vi.fn(),
) {
  const controller = new AbortController()
  const task = await openPdf(await loadPdfjs(), src, {
    signal: controller.signal,
    onProgress,
    onRangeError,
    onRangesRecovered,
  })
  return { task, controller, onProgress }
}

/** Resolves once no request has arrived for a while, so background downloads are counted too. */
async function requestsSettled() {
  for (let seen = -1; seen !== hits.length; ) {
    seen = hits.length
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

describe('openPdf', () => {
  it('reads a page with 206 responses behind a cross-origin redirect, not the whole file', async () => {
    const { task } = await open()
    const doc = await task.promise
    expect(doc.numPages).toBe(320)
    const { items } = await (await doc.getPage(300)).getTextContent()
    expect(items.map((item) => ('str' in item ? item.str : '')).join(' ')).toContain('Page 300')
    await requestsSettled()

    expect(hits.length).toBeGreaterThan(1)
    expect(hits.every((hit) => hit.status === 206)).toBe(true)
    expect(apiHits).toBe(hits.length) // every range is re-authorized
    expect(hits.reduce((sum, hit) => sum + hit.bytes, 0)).toBeLessThan(file.length / 4)
    await task.destroy()
  })

  it('downloads everything once, with progress, when the server has no Range support', async () => {
    ranges = false
    const { task, onProgress } = await open()
    expect((await task.promise).numPages).toBe(320)
    expect(hits).toEqual([{ range: undefined, status: 200, bytes: file.length }])
    expect(onProgress).toHaveBeenLastCalledWith(100)
    await task.destroy()
  })

  it('retries a range after a temporary failure', async () => {
    let failures = 1
    failWith = (range) => (range?.startsWith('bytes=0-') || failures-- <= 0 ? null : 503)
    const onRangeError = vi.fn()
    const { task } = await open(onRangeError)
    expect((await task.promise).numPages).toBe(320)
    expect(hits.some((hit) => hit.status === 503)).toBe(true)
    expect(onRangeError).not.toHaveBeenCalled()
    await task.destroy()
  })

  it('reports a range that is refused, without retrying', async () => {
    failWith = (range) => (range?.startsWith('bytes=0-') ? null : 403)
    const error = await new Promise((resolve) => void open(resolve))
    expect(toReaderError(error)).toMatchObject({ code: 'unauthorized', status: 403 })
    const refused = hits.filter((hit) => hit.status === 403).map((hit) => hit.range)
    expect(new Set(refused).size).toBe(refused.length)
  })

  it('asks for failed ranges again once the browser is online', async () => {
    // Node has no `online` event of its own.
    const events = new EventTarget()
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    failWith = (range) => (range?.startsWith('bytes=0-') ? null : 403)
    const recovered = vi.fn()
    let task: Awaited<ReturnType<typeof open>>['task'] | undefined
    await new Promise((resolve) => {
      void open(resolve, undefined, recovered).then((opened) => (task = opened.task))
    })
    await requestsSettled()
    expect(recovered).not.toHaveBeenCalled()

    failWith = () => null
    hits = []
    events.dispatchEvent(new Event('online'))
    events.dispatchEvent(new Event('online')) // an unstable connection
    expect((await task!.promise).numPages).toBe(320)
    expect(recovered).toHaveBeenCalled()
    const asked = hits.map((hit) => hit.range)
    expect(new Set(asked).size).toBe(asked.length)
    vi.unstubAllGlobals()
    await task!.destroy()
  })

  it.each([
    [401, 'unauthorized'],
    [404, 'not_found'],
    [416, 'invalid'], // an empty file has no satisfiable range
  ])('maps HTTP %i to %s', async (status, code) => {
    failWith = () => status
    const error = await open().catch((cause: unknown) => cause)
    expect(toReaderError(error)).toMatchObject({ code, status })
  })
})
