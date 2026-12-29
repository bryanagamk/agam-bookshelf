import { createHash } from 'node:crypto'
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

// The browser refuses such a page as the answer to a navigation.
it('does not store a page that the server got by sending it elsewhere', async () => {
  const listeners: Record<string, (event: object) => void> = {}
  const self = {
    addEventListener: (type: string, listener: (event: object) => void) =>
      void (listeners[type] = listener),
    skipWaiting: vi.fn(),
  }
  const put = vi.fn(async () => {})
  const caches = { open: async () => ({ match: async () => undefined, put }) }
  const answer = Object.defineProperty(new Response('halaman v1'), 'redirected', { value: true })
  const source = readFileSync('src/pwa/sw.js', 'utf8')
  new Function('self', 'caches', 'fetch', 'VERSION', 'FILES', source)(
    self, caches, async () => answer, 'v1', [],
  )
  let installing!: Promise<unknown>
  listeners.install({ waitUntil: (work: Promise<unknown>) => (installing = work) })
  await expect(installing).rejects.toThrow('200 untuk /')
  expect(put).not.toHaveBeenCalled()
  expect(self.skipWaiting).not.toHaveBeenCalled()
})

it('does not store the page of another version', async () => {
  const listeners: Record<string, (event: object) => void> = {}
  const self = {
    addEventListener: (type: string, listener: (event: object) => void) =>
      void (listeners[type] = listener),
    skipWaiting: vi.fn(),
  }
  const put = vi.fn(async () => {})
  const caches = { open: async () => ({ match: async () => undefined, put }) }
  const source = readFileSync('src/pwa/sw.js', 'utf8')
  new Function('self', 'caches', 'fetch', 'VERSION', 'FILES', source)(
    self, caches, async () => new Response('halaman v2'), 'v1', [],
  )
  let installing!: Promise<unknown>
  listeners.install({ waitUntil: (work: Promise<unknown>) => (installing = work) })
  await expect(installing).rejects.toThrow('versi lain')
  expect(put).not.toHaveBeenCalled()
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
      delete: vi.fn(async (name: string) => all.delete(name)),
      match: vi.fn(async (url: string, { cacheName }: { cacheName?: string } = {}) =>
        all.get(cacheName ?? 'agam-app-v1')?.get(url)?.clone(),
      ),
    }
    const listeners: Record<string, (event: object) => void> = {}
    const update = vi.fn(async () => {})
    const registration: { update: () => Promise<void>; installing?: object; waiting?: object } = { update }
    const self = {
      addEventListener: (type: string, listener: (event: object) => void) =>
        void (listeners[type] = listener),
      location: { origin: ORIGIN },
      registration,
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
      const text = answer.then((response) => response.clone().text())
      text.catch(() => {}) // for a test that only looks at `answer`
      return { answer, text, done: () => text.then(() => Promise.all(work)) }
    }
    const reload = (data: object = {}) => {
      const port = { postMessage: vi.fn() }
      listeners.message({ data: { type: 'reload', ...data }, ports: [port], waitUntil: () => {} })
      expect(port.postMessage).toHaveBeenCalledOnce()
    }
    const version = () => {
      const port = { postMessage: vi.fn() }
      listeners.message({ data: { type: 'version' }, ports: [port], waitUntil: () => {} })
      return port.postMessage.mock.calls
    }
    return { all, caches, open, registration, reload, server, update, version }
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

  it('says which version it is', () => {
    expect(start().version()).toEqual([['v1']])
  })

  it('does not ask for a version that it has itself, unless the browser says that it is a reload', async () => {
    const { open, reload, server } = start()
    reload({ build: 'v1' })
    expect(await open().text).toBe('halaman v1')
    server.mockResolvedValue(page('v2'))
    reload({ build: 'v1' })
    expect(await open('/', { isReloadNavigation: true }).text).toBe('halaman v2')
  })

  it.each([
    ['the browser', undefined, 4000],
    ['the app', {}, 10_000],
    ['the app, for another version,', { build: 'v2' }, 10_000],
    ['the app, for this version,', { build: 'v1' }, 4000],
  ])('opens the copy after all when %s reloads and the server never answers', async (_, asked, limit) => {
    vi.useFakeTimers()
    const { open, reload } = start()
    if (asked) reload(asked)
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

  it.each([404, 503])('keeps a copy that does not work when the server answers %i', async (status) => {
    const { all, open, reload, server } = start()
    server.mockResolvedValue(new Response('rusak', { status }))
    reload({ isBroken: true })
    await open().text
    expect([...all.get('agam-app-v1')!.keys()]).toEqual(['/', ...FILES])
  })

  it('throws away the other versions too, because a damaged file is copied from one to the next', async () => {
    const { all, open, reload, server } = start()
    all.set('agam-app-v0', new Map([['/assets/a.js', page('rusak')]]))
    server.mockImplementation(async () => page('v1'))
    reload({ isBroken: true })
    await open().done()
    expect([...all.keys()]).toEqual(['agam-app-v1'])
  })

  // It would take over with nothing on the device.
  it.each(['installing', 'waiting'] as const)(
    'throws away only its own copy while the next version is %s',
    async (state) => {
      const { all, open, registration, reload, server } = start()
      registration[state] = {}
      all.set('agam-app-v2', new Map([['/assets/b.js', page('v2')]]))
      server.mockImplementation(async (url) => (url === '/assets/a.js' ? page('baru') : page('v1')))
      reload({ isBroken: true })
      await open().done()
      expect([...all.get('agam-app-v2')!.keys()]).toEqual(['/assets/b.js'])
      expect(await all.get('agam-app-v1')!.get('/assets/a.js')!.text()).toBe('halaman baru')
    },
  )

  it('does not wait for a storage that does not throw away its copy', async () => {
    vi.useFakeTimers()
    const { caches, open, reload, server } = start()
    caches.delete.mockImplementation(never)
    server.mockResolvedValue(page('v2'))
    reload({ isBroken: true })
    const { text } = open()
    await vi.advanceTimersByTimeAsync(1000)
    expect(await Promise.race([text, 'masih menunggu'])).toBe('halaman v2')
  })

  it('passes on the answer of the server when the storage does not give the copy after all', async () => {
    vi.useFakeTimers()
    const { caches, open, server } = start()
    caches.match.mockImplementation(never)
    server.mockImplementation(async () => new Response('rusak', { status: 503 }))
    const { text } = open('/', { isReloadNavigation: true })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await Promise.race([text, 'masih menunggu'])).toBe('rusak')
  })

  it('does not keep a page that the server got by sending it elsewhere', async () => {
    const { all, open, server } = start()
    const answer = page('v1', { 'Content-Security-Policy': 'lain' })
    server.mockResolvedValue(Object.defineProperty(answer, 'redirected', { value: true }))
    await open().done()
    expect(all.get('agam-app-v1')!.get('/')!.headers.has('Content-Security-Policy')).toBe(false)
  })

  // The next service worker has to wait for it.
  it('gives up checking a server that never answers', async () => {
    const limit = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal)
    const { open, server } = start()
    server.mockImplementation(
      (_url, init) =>
        new Promise((_, reject) =>
          (init as RequestInit).signal?.addEventListener('abort', () => reject(new Error('terlalu lama'))),
        ),
    )
    const opening = open()
    await opening.text
    await vi.waitFor(() => expect(server).toHaveBeenCalledOnce())
    expect(timeout).toHaveBeenCalledExactlyOnceWith(10_000)
    limit.abort()
    await opening.done()
  })

  describe('with nothing on the device', () => {
    it('says so when the server never answers, and can load it again', async () => {
      vi.useFakeTimers()
      const { open } = start({ stored: [] })
      const seen = vi.fn()
      const opening = open('/shelves')
      void opening.answer.then(seen)
      await vi.advanceTimersByTimeAsync(28_999)
      expect(seen).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(seen).toHaveBeenCalledOnce()
      const answer = await opening.answer
      expect(answer.status).toBe(504)
      expect(answer.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
      const html = await opening.text
      expect(html).toContain('Server belum menjawab')
      // Its only script is the one that its policy allows.
      const scripts = [...html.matchAll(/<script>(.*?)<\/script>/gs)]
      expect(scripts).toHaveLength(1)
      const hash = createHash('sha256').update(scripts[0][1]).digest('base64')
      expect(answer.headers.get('Content-Security-Policy')).toContain(`script-src 'sha256-${hash}'`)
    })

    it('still waits for a server that is slow, and has a copy the next time', async () => {
      vi.useFakeTimers()
      const { all, open, server } = start({ stored: [] })
      server.mockImplementation(async () => page('v1'))
      server.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(page('v1')), 20_000)),
      )
      const opening = open()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await opening.text).toBe('halaman v1')
      await opening.done()
      expect([...all.get('agam-app-v1')!.keys()].sort()).toEqual(['/', ...FILES])
    })

    it('leaves it to the browser to say that there is no internet', async () => {
      const { open, server } = start({ stored: [] })
      server.mockRejectedValue(new TypeError('offline'))
      await expect(open().answer).rejects.toThrow('offline')
    })
  })
})
