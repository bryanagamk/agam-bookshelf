import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.restoreAllMocks())

it('gives up on a file that never arrives, so that the installation can be tried again', async () => {
  const limit = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
  const listeners: Record<string, (event: object) => void> = {}
  const self = {
    addEventListener: (type: string, listener: (event: object) => void) =>
      void (listeners[type] = listener),
    skipWaiting: vi.fn(),
  }
  const caches = {
    open: async () => ({ match: async () => undefined, put: async () => {} }),
    match: async () => undefined,
  }
  const neverAnswers = vi.fn(
    (_url: string, { signal }: RequestInit) =>
      new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('terlalu lama'))),
      ),
  )
  const source = readFileSync('src/pwa/sw.js', 'utf8')
  new Function('self', 'caches', 'fetch', 'VERSION', 'FILES', source)(
    self, caches, neverAnswers, 'v1', ['/assets/a.js'],
  )
  let installing!: Promise<unknown>
  listeners.install({ waitUntil: (work: Promise<unknown>) => (installing = work) })
  await vi.waitFor(() => expect(neverAnswers).toHaveBeenCalledOnce())
  limit.abort()
  await expect(installing).rejects.toThrow('terlalu lama')
  expect(timeout).toHaveBeenCalledWith(120_000)
  expect(self.skipWaiting).not.toHaveBeenCalled()
})
