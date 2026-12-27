import { QueryClient } from '@tanstack/react-query'
import { createMemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { guardLogout } from '@/lib/logout-guard'
import { setUnsavedWork } from '@/lib/unsaved-work'
import { followUpdates } from './updates'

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

function start(at = '/') {
  const client = new QueryClient()
  const broken = () => Promise.reject(new TypeError('Importing a module script failed.'))
  const router = createMemoryRouter(
    [
      { path: '/broken', lazy: broken, errorElement: 'rusak' },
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

it('takes the new version at once when a page of the old one is gone', async () => {
  const { router, reload } = start()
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
