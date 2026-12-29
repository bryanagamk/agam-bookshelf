import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

describe('opening a page', () => {
  const ORIGIN = 'https://buku.test'
  const FILES = ['/assets/a.js', '/boot.js?v=1']
  const never = () => new Promise<never>(() => {})
  const page = (build: string, more: Record<string, string> = {}) =>
    new Response(`halaman ${build}`, { headers: { ETag: build, ...more } })

  /** Service worker `v1`, whose copy has these files. */
  function start({ stored = ['/', ...FILES] } = {}) {
    const all = new Map([['agam-app-v1', new Map(stored.map((url) => [url, page('v1')]))]])
    const cacheOf = (name: string) => {
      const files = all.get(name) ?? new Map<string, Response>()
      all.set(name, files)
      return {
        keys: async () => [...files.keys()].map((url) => ({ url: ORIGIN + url })),
        match: async (url: string) => files.get(url)?.clone(),
        put: async (url: string, response: Response) => void files.set(url, response),
      }
    }
    const caches = {
      open: vi.fn(async (name: string) => cacheOf(name)),
      has: async (name: string) => all.has(name),
      keys: async () => [...all.keys()],
      delete: async (name: string) => all.delete(name),
      match: async (url: string, { cacheName }: { cacheName?: string } = {}) =>
        all.get(cacheName ?? 'agam-app-v1')?.get(url)?.clone(),
    }
    const listeners: Record<string, (event: object) => void> = {}
    const update = vi.fn(async () => {})
    const self = {
      addEventListener: (type: string, listener: (event: object) => void) =>
        void (listeners[type] = listener),
      location: { origin: ORIGIN },
      registration: { update },
    }
    const server = vi.fn<(...asked: unknown[]) => Promise<Response>>(never)
    const source = readFileSync('src/pwa/sw.js', 'utf8')
    new Function('self', 'caches', 'fetch', 'VERSION', 'FILES', source)(self, caches, server, 'v1', FILES)

    const open = (path = '/', more: object = {}) => {
      let answer!: Promise<Response>
      const work: Promise<unknown>[] = []
      listeners.fetch({
        request: { method: 'GET', url: ORIGIN + path, mode: 'navigate', cache: 'default', ...more },
        respondWith: (response: Promise<Response>) => (answer = response),
        waitUntil: (promise: Promise<unknown>) => work.push(promise),
      })
      const text = answer.then((response) => response.text())
      return { text, done: () => text.then(() => Promise.all(work)) }
    }
    const reload = (data: object = {}) => {
      const port = { postMessage: vi.fn() }
      listeners.message({ data: { type: 'reload', ...data }, ports: [port], waitUntil: () => {} })
      expect(port.postMessage).toHaveBeenCalledOnce()
    }
    return { all, caches, open, reload, server, update }
  }
  afterEach(() => vi.useRealTimers())

  it('does not wait for the server', { timeout: 1000 }, async () => {
    const { open } = start()
    expect(await open('/shelves').text).toBe('halaman v1')
  })

  it('takes new headers of the same version for the next time', async () => {
    const { all, open, server, update } = start()
    server.mockResolvedValue(page('v1', { 'Content-Security-Policy': 'baru' }))
    await open().done()
    expect(all.get('agam-app-v1')!.get('/')!.headers.get('Content-Security-Policy')).toBe('baru')
    expect(update).not.toHaveBeenCalled()
  })

  // Being replaced while the page loads its files makes all of them fail in Chromium.
  it('leaves it to the browser to look for the next version, and keeps its own page', async () => {
    const { all, open, server, update } = start()
    server.mockResolvedValue(page('v2'))
    await open().done()
    expect(update).not.toHaveBeenCalled()
    expect(await all.get('agam-app-v1')!.get('/')!.text()).toBe('halaman v1')
  })

  it.each([404, 500, 503])('keeps its copy when the server answers %i', async (status) => {
    const { all, open, server, update } = start()
    server.mockResolvedValue(new Response('rusak', { status }))
    await open().done()
    expect(await all.get('agam-app-v1')!.get('/')!.text()).toBe('halaman v1')
    expect(update).not.toHaveBeenCalled()
  })

  it('does not bring back a copy that was deleted meanwhile', async () => {
    const { all, open, server } = start()
    let answer!: (response: Response) => void
    server.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const opening = open()
    await opening.text
    all.clear() // SERVICE_WORKER=off
    answer(page('v1'))
    await opening.done()
    expect([...all.keys()]).toEqual([])
  })

  it('asks the server when a file of its copy is missing', async () => {
    const { open, server } = start({ stored: ['/', '/assets/a.js'] })
    server.mockResolvedValue(page('v2'))
    expect(await open().text).toBe('halaman v2')
  })

  it.each([
    ['cannot be reached', () => Promise.reject(new TypeError('offline'))],
    ['answers 503', async () => new Response('rusak', { status: 503 })],
  ])('opens a copy that misses a file after all when the server %s', async (_, answer) => {
    const { open, server } = start({ stored: ['/', '/assets/a.js'] })
    server.mockImplementation(answer)
    expect(await open().text).toBe('halaman v1')
  })

  it('opens a copy that misses a file once the server has had its time', async () => {
    vi.useFakeTimers()
    const { open } = start({ stored: ['/', '/assets/a.js'] })
    const seen = vi.fn()
    void open().text.then(seen)
    await vi.advanceTimersByTimeAsync(3999)
    expect(seen).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(seen).toHaveBeenCalledWith('halaman v1')
  })

  it('asks the server when the storage does not answer', async () => {
    vi.useFakeTimers()
    const { caches, open, server } = start()
    caches.open.mockImplementation(never)
    server.mockResolvedValue(page('v2'))
    const { text } = open()
    await vi.advanceTimersByTimeAsync(1000)
    expect(await text).toBe('halaman v2')
  })

  it.each(['/THIRD_PARTY_NOTICES.txt', '/healthz', '/favicon.svg'])(
    'leaves %s to the server',
    async (path) => {
      const { open, server } = start()
      server.mockResolvedValue(new Response('bukan halaman'))
      expect(await open(path).text).toBe('bukan halaman')
    },
  )

  it.each([
    ['the app asks for it', {}, true],
    ['the browser says so', { isReloadNavigation: true }, false],
    ['the browser only says it like this', { cache: 'no-cache' }, false],
  ])('gets the page of the server when it is reloaded: %s', async (_, request, isAsked) => {
    const { open, reload, server } = start()
    server.mockResolvedValue(page('v2'))
    if (isAsked) reload()
    expect(await open('/', request).text).toBe('halaman v2')
    // Only this once.
    expect(await open().text).toBe('halaman v1')
  })

  it('does not ask for a version that it has itself', async () => {
    const { open, reload } = start()
    reload({ build: 'v1' })
    expect(await open().text).toBe('halaman v1')
  })

  it.each([
    ['the browser', 4000],
    ['the app', 10_000],
  ])('opens the copy after all when %s reloads and the server never answers', async (who, limit) => {
    vi.useFakeTimers()
    const { open, reload } = start()
    if (who === 'the app') reload()
    const seen = vi.fn()
    void open('/', { isReloadNavigation: true }).text.then(seen)
    await vi.advanceTimersByTimeAsync(limit - 1)
    expect(seen).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(seen).toHaveBeenCalledWith('halaman v1')
  })

  it('throws away a copy that does not work, but only for one of the server', async () => {
    const { all, open, reload, server } = start()
    server.mockRejectedValueOnce(new TypeError('offline'))
    reload({ isBroken: true })
    expect(await open().text).toBe('halaman v1')
    server.mockImplementation(async (url) => (typeof url === 'string' && url !== '/' ? new Response(url) : page('v1')))
    reload({ isBroken: true })
    await open().done()
    expect(await all.get('agam-app-v1')!.get('/assets/a.js')!.text()).toBe('/assets/a.js')
  })
})
