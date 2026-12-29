import { QueryClient } from '@tanstack/react-query'
import { createMemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardLogout } from '@/lib/logout-guard'
import { setUnsavedWork } from '@/lib/unsaved-work'
import { followUpdates, registerServiceWorker } from './updates'

const page = (build: string) => `<meta name="agam-build" content="${build}" />`
let deployed: string
let cleanUp: (() => void)[]

beforeEach(() => {
  sessionStorage.clear()
  document.head.innerHTML = page('lama')
  deployed = 'baru'
  cleanUp = []
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(page(deployed)))),
  )
})
afterEach(() => {
  cleanUp.forEach((stop) => stop())
  document.head.innerHTML = ''
  vi.unstubAllGlobals()
})

function start(at = '/', loader = () => Promise.resolve(null)) {
  const client = new QueryClient()
  const broken = () => Promise.reject(new TypeError('Importing a module script failed.'))
  const router = createMemoryRouter(
    [
      { path: '/broken', lazy: broken, errorElement: 'rusak' },
      { path: '/slow', loader, element: null },
      { path: '*', element: null },
    ],
    { initialEntries: [at] },
  )
  const reload = vi.fn()
  cleanUp.push(followUpdates(router, client, { reload }), () => router.dispose())
  return { client, router, reload }
}
/** Tab tahu ada versi baru, tetapi belum berpindah halaman. */
async function learn() {
  const calls = vi.mocked(fetch).mock.calls.length
  window.dispatchEvent(new Event('online'))
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(calls + 1))
  await new Promise((resolve) => setTimeout(resolve, 10))
}

it('takes a new version when the user goes to another page, not before', async () => {
  const { router, reload } = start()
  await learn()
  expect(reload).not.toHaveBeenCalled()
  await router.navigate('/?q=a')
  expect(reload).not.toHaveBeenCalled()
  await router.navigate('/shelves')
  expect(reload).toHaveBeenCalledOnce()
})

it('leaves a page of the same version alone', async () => {
  deployed = 'lama'
  const { router, reload } = start()
  await learn()
  await router.navigate('/shelves')
  expect(reload).not.toHaveBeenCalled()
})

it('waits when leaving a book, going back, saving, or with work that is not saved', async () => {
  const { client, router, reload } = start('/read/1')
  await learn()
  await router.navigate('/books/1')
  await router.navigate(-1)
  await router.navigate(1)
  expect(reload).not.toHaveBeenCalled()

  let saved!: () => void
  const saving = client
    .getMutationCache()
    .build(client, { mutationFn: () => new Promise<void>((resolve) => (saved = resolve)) })
    .execute(undefined)
  await router.navigate('/a')
  saved()
  await saving
  const release = guardLogout(() => Promise.resolve(true))
  await router.navigate('/b')
  release()
  expect(reload).not.toHaveBeenCalled()
  await router.navigate('/c')
  expect(reload).toHaveBeenCalledOnce()
})

it('reloads once per version, also when the server keeps answering with it', async () => {
  const { router, reload } = start()
  await learn()
  await router.navigate('/a')
  await router.navigate('/b')
  expect(reload).toHaveBeenCalledOnce()
  deployed = 'terbaru'
  await learn()
  await router.navigate('/c')
  expect(reload).toHaveBeenCalledTimes(2)
})

it('does not go back and forth between two servers with different versions', async () => {
  const visits = [
    { own: 'lama', other: 'baru', reloads: 1 },
    { own: 'baru', other: 'lama', reloads: 1 },
    { own: 'lama', other: 'baru', reloads: 0 },
    { own: 'baru', other: 'lama', reloads: 0 },
  ]
  for (const { own, other, reloads } of visits) {
    document.head.innerHTML = page(own)
    deployed = other
    const { router, reload } = start()
    await router.navigate('/broken')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(reload).toHaveBeenCalledTimes(reloads)
    cleanUp.splice(0).forEach((stop) => stop())
  }
})

it('takes a version that was withdrawn and deployed again, but only after a while', async () => {
  const visit = async (own: string, other: string) => {
    document.head.innerHTML = page(own)
    deployed = other
    const { router, reload } = start()
    await learn()
    await router.navigate('/shelves')
    cleanUp.splice(0).forEach((stop) => stop())
    return reload.mock.calls.length
  }
  const now = vi.spyOn(Date, 'now')
  const at = (minutes: number) => now.mockReturnValue(1_800_000_000_000 + minutes * 60_000)
  at(0)
  expect(await visit('v1', 'v2')).toBe(1)
  at(2)
  expect(await visit('v2', 'v1')).toBe(1)
  at(4)
  expect(await visit('v1', 'v2')).toBe(0)
  at(9)
  expect(await visit('v1', 'v2')).toBe(0)
  at(11)
  expect(await visit('v1', 'v2')).toBe(1)
  // Servers that take turns for an hour: never more than once in ten minutes for each.
  let reloads = 0
  let [own, other] = ['v2', 'v1']
  for (let minute = 12; minute < 72; minute += 0.5) {
    at(minute)
    if (!(await visit(own, other))) continue
    reloads++
    ;[own, other] = [other, own]
  }
  expect(reloads).toBeLessThanOrEqual(12)
  now.mockRestore()
})

it('takes the new version at once when a page of the old one is gone', async () => {
  const { router, reload } = start()
  await router.navigate('/broken')
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
})

it('takes it on the next page when a dialog of the old version is gone, not at once', async () => {
  const { router, reload } = start()
  window.dispatchEvent(new Event('vite:preloadError'))
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(reload).not.toHaveBeenCalled()
  // Sudah diketahui: menekan berkali-kali tidak bertanya lagi.
  window.dispatchEvent(new Event('vite:preloadError'))
  expect(fetch).toHaveBeenCalledOnce()
  await router.navigate('/shelves')
  expect(reload).toHaveBeenCalledOnce()
})

it('asks the server once for all that fails at the same time', async () => {
  deployed = 'lama'
  let answer = () => {}
  vi.mocked(fetch).mockReturnValueOnce(
    new Promise((resolve) => (answer = () => resolve(new Response(page(deployed))))),
  )
  const { router } = start()
  for (let row = 0; row < 24; row++) window.dispatchEvent(new Event('vite:preloadError'))
  await router.navigate('/broken')
  expect(fetch).toHaveBeenCalledOnce()
  answer()
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(fetch).toHaveBeenCalledOnce()
  // Bukan untuk selamanya.
  window.dispatchEvent(new Event('vite:preloadError'))
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('does not wait forever for an answer that never comes', async () => {
  const timeout = new AbortController()
  const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal)
  vi.mocked(fetch).mockImplementationOnce(
    (_, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('TimeoutError'))),
      ),
  )
  const { router, reload } = start()
  window.dispatchEvent(new Event('vite:preloadError'))
  timeout.abort()
  await new Promise((resolve) => setTimeout(resolve, 10))
  limit.mockRestore()
  await router.navigate('/broken')
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
})

it('does not reload for a page that fails in the same version', async () => {
  deployed = 'lama'
  const { router, reload } = start()
  await router.navigate('/broken')
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(reload).not.toHaveBeenCalled()
})

it('keeps what is only in memory, also when a page of the old version is gone', async () => {
  const { router, reload } = start()
  await learn()
  setUnsavedWork('ulasan', true)
  await router.navigate('/a')
  await router.navigate('/broken')
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(reload).not.toHaveBeenCalled()

  setUnsavedWork('ulasan', false)
  await router.navigate('/b')
  expect(reload).toHaveBeenCalledOnce()
})

it('keeps an upload that is running when a page of the old version is gone', async () => {
  const { router, reload } = start()
  const release = guardLogout(() => Promise.resolve(true))
  await router.navigate('/broken')
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  await new Promise((resolve) => setTimeout(resolve, 10))
  release()
  expect(reload).not.toHaveBeenCalled()
})

describe('a page that was opened from the device', () => {
  let stored: string[]
  let container: EventTarget & { controller: object | null }
  /** The service worker of this version is in charge; one from before AB-074 does not say which. */
  const controller = (version?: string) => ({
    postMessage: ({ type }: { type: string }, [port]: MessagePort[]) =>
      type === 'version' && version && port.postMessage(version),
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
  /** The service worker of the next version is in charge. */
  const takeOver = async () => {
    stored.push('agam-app-baru')
    container.dispatchEvent(new Event('controllerchange'))
    await settle()
  }
  beforeEach(() => {
    stored = ['agam-app-lama']
    container = Object.assign(new EventTarget(), {
      controller: controller('lama'),
      getRegistration: async () => undefined,
    })
    vi.stubGlobal('navigator', { serviceWorker: container })
    vi.stubGlobal('caches', {
      match: async (_: string, { cacheName }: { cacheName: string }) =>
        stored.includes(cacheName) ? new Response() : undefined,
    })
  })

  it('takes the new version by itself once that is on the device, and only once', async () => {
    const { reload } = start()
    await settle()
    expect(fetch).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
    await takeOver()
    await takeOver()
    expect(reload).toHaveBeenCalledExactlyOnceWith('baru')
  })

  // After a rollback. Its files fail when it is loaded while the service worker is being replaced.
  it('waits for the service worker of a version that is still on the device from before', async () => {
    stored.push('agam-app-baru')
    const { reload } = start()
    await settle()
    expect(fetch).toHaveBeenCalledOnce()
    expect(reload).not.toHaveBeenCalled()
    await takeOver()
    expect(reload).toHaveBeenCalledOnce()
  })

  it.each(['pointerdown', 'keydown', 'wheel', 'input'])(
    'waits for the next page when it is being used: %s',
    async (type) => {
      const { router, reload } = start()
      document.body.dispatchEvent(new Event(type, { bubbles: true }))
      await takeOver()
      expect(reload).not.toHaveBeenCalled()
      await router.navigate('/shelves')
      expect(reload).toHaveBeenCalledOnce()
    },
  )

  it('waits when it was used before this was watched', async () => {
    Object.assign(navigator, { userActivation: { hasBeenActive: true } })
    const { reload } = start()
    await takeOver()
    expect(reload).not.toHaveBeenCalled()
  })

  it('leaves a book alone, and work that is not saved', async () => {
    const reader = start('/read/1')
    await takeOver()
    expect(reader.reload).not.toHaveBeenCalled()
    cleanUp.splice(0).forEach((stop) => stop())
    setUnsavedWork('ulasan', true)
    const { reload } = start()
    await takeOver()
    setUnsavedWork('ulasan', false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('takes the new version whose service worker took over before this was watched', async () => {
    stored.push('agam-app-baru')
    container.controller = controller('baru')
    const { reload } = start()
    await vi.waitFor(() => expect(reload).toHaveBeenCalledExactlyOnceWith('baru'))
    await takeOver()
    expect(reload).toHaveBeenCalledOnce()
  })

  // It may be about to be replaced by the one of the server.
  it.each(['lama', 'lain', undefined])(
    'does not take a version that is on the device while another service worker is in charge: %s',
    async (version) => {
      stored.push('agam-app-baru', 'agam-app-lain')
      container.controller = controller(version)
      const { reload } = start()
      await settle()
      expect(fetch).toHaveBeenCalledOnce()
      expect(reload).not.toHaveBeenCalled()
    },
  )

  it('waits for the next page when it was used before a service worker that took over was asked', async () => {
    stored.push('agam-app-baru')
    container.controller = controller('baru')
    const { router, reload } = start()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await settle()
    expect(reload).not.toHaveBeenCalled()
    await router.navigate('/shelves')
    expect(reload).toHaveBeenCalledOnce()
  })

  it('stays when the version of the server is not on the device', async () => {
    const { reload } = start()
    await settle()
    container.dispatchEvent(new Event('controllerchange'))
    await settle()
    expect(reload).not.toHaveBeenCalled()
  })

  it('is left alone by the first service worker, which only takes over the page that installed it', async () => {
    container.controller = null
    const { reload } = start()
    await takeOver()
    expect(fetch).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
    await takeOver()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('does not stop the user who is on the way to another page', async () => {
    const { router, reload } = start('/', () => new Promise(() => {}))
    await settle()
    void router.navigate('/slow')
    await vi.waitFor(() => expect(router.state.navigation.state).toBe('loading'))
    await takeOver()
    expect(reload).not.toHaveBeenCalled()
  })

  it('stays when it is the version of the server', async () => {
    deployed = 'lama'
    const { reload } = start()
    await takeOver()
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('the registration of the service worker', () => {
  class Worker extends EventTarget {
    state: string
    postMessage = vi.fn()
    constructor(state: string) {
      super()
      this.state = state
    }
    become(state: string) {
      this.state = state
      this.dispatchEvent(new Event('statechange'))
    }
  }
  /** `ready` never comes, as after SERVICE_WORKER=off. */
  function browser(registration: object, more: object = {}) {
    const container = Object.assign(new EventTarget(), {
      controller: null,
      ready: new Promise(() => {}),
      register: vi.fn(async () => registration),
      getRegistration: async () => undefined,
      ...more,
    })
    vi.stubGlobal('navigator', { serviceWorker: container })
    return container
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

  it('asks the worker that is active to take over the page', async () => {
    const active = new Worker('activated')
    browser({ active })
    registerServiceWorker()
    await vi.waitFor(() => expect(active.postMessage).toHaveBeenCalledExactlyOnceWith('claim'))
  })

  it('waits for the first one to become active', async () => {
    const installing = new Worker('installing')
    browser({ active: null, waiting: null, installing })
    registerServiceWorker()
    await settle()
    installing.become('installed')
    await settle()
    expect(installing.postMessage).not.toHaveBeenCalled()
    installing.become('activating')
    await vi.waitFor(() => expect(installing.postMessage).toHaveBeenCalledExactlyOnceWith('claim'))
  })

  it('is tried again when the first one failed, but not when it was switched off', async () => {
    const failed = browser({ active: null, waiting: null, installing: null })
    start()
    await learn()
    expect(failed.register).toHaveBeenCalledOnce()
    const off = browser({}, { controller: new Worker('activated') })
    await learn()
    expect(off.register).not.toHaveBeenCalled()
  })
})
