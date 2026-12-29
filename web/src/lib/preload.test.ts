import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CHUNK_FAILED } from '@/app/chunk-failed'
import { preload } from './preload'

const server = vi.fn<(url: string) => Promise<Response>>()
const failed = vi.fn()
const load = vi.fn(async () => 'modul')
const requests = () => server.mock.calls.map(([url]) => url)

beforeEach(() => {
  server.mockImplementation(async () => new Response('kode'))
  vi.stubGlobal('fetch', server)
  window.addEventListener('vite:preloadError', failed)
})
afterEach(() => {
  window.removeEventListener('vite:preloadError', failed)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.head.innerHTML = ''
})

it.each([
  ['the connection is gone', async () => Promise.reject(new TypeError('Failed to fetch'))],
  ['the file is gone', async () => new Response('', { status: 404 })],
  [
    'the connection breaks halfway',
    async () => new Response(new ReadableStream({ start: (stream) => stream.error(new Error()) })),
  ],
])('does not import when %s, and asks again the next time', async (what, answer) => {
  const [here, gone] = [`assets/ada ${what}.js`, `assets/hilang ${what}.js`]
  server.mockImplementation((url) =>
    url === `/${gone}` ? answer() : Promise.resolve(new Response('kode')),
  )
  await expect(preload(load, [here, gone])).rejects.toThrow(CHUNK_FAILED)
  // Browser mengingat import yang gagal, jadi tidak boleh sempat terjadi.
  expect(load).not.toHaveBeenCalled()
  expect(failed).toHaveBeenCalledOnce()

  server.mockClear()
  server.mockImplementation(async () => new Response('kode'))
  await expect(preload(load, [here, gone])).resolves.toBe('modul')
  expect(requests()).toEqual([`/${gone}`])
  expect(failed).toHaveBeenCalledOnce()
})

it('asks for a file once, and not for what the page itself has', async () => {
  document.head.innerHTML = '<link rel="modulepreload" href="/assets/kerangka.js">'
  const files = ['assets/kerangka.js', 'assets/bersama.js']
  await Promise.all([preload(load, files), preload(load, files)])
  await preload(load, files)
  expect(requests()).toEqual(['/assets/bersama.js'])
  expect(load).toHaveBeenCalledTimes(3)
})

it('waits for the styles, in their own order', async () => {
  let first = () => {}
  server.mockImplementation((url) =>
    url === '/assets/a.css'
      ? new Promise((resolve) => (first = () => resolve(new Response(''))))
      : Promise.resolve(new Response('')),
  )
  const loading = preload(load, ['assets/a.css', 'assets/b.css'])
  await new Promise((resolve) => setTimeout(resolve))
  first()
  const links = () => [...document.head.querySelectorAll('link')]
  await vi.waitFor(() =>
    expect(links().map((link) => link.getAttribute('href'))).toEqual([
      '/assets/a.css',
      '/assets/b.css',
    ]),
  )
  expect(load).not.toHaveBeenCalled()
  links().forEach((link) => link.dispatchEvent(new Event('load')))
  await expect(loading).resolves.toBe('modul')
})
