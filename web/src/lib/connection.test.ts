import { onlineManager } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { server } from '@/mocks/node'
import { watchConnection } from './connection'

let onLine: boolean
let stop: () => void
const askServer = vi.fn()
const onOnline = vi.fn()

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  window.addEventListener('online', onOnline)
  stop = watchConnection(askServer)
  // Offline, dan event `online` nanti terlewat.
  onLine = false
  onlineManager.setOnline(false)
})
afterEach(() => {
  stop()
  window.removeEventListener('online', onOnline)
  onlineManager.setOnline(true)
  server.resetHandlers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.useRealTimers()
})
afterAll(() => server.close())

it.each([
  ['the app is shown again', () => document.dispatchEvent(new Event('visibilitychange'))],
  ['the page comes back', () => window.dispatchEvent(new Event('pageshow'))],
  ['some time has passed', () => vi.advanceTimersByTime(15_000)],
])('notices a missed connection when %s, and tells everybody', (_, happen) => {
  onLine = true
  happen()
  expect(onlineManager.isOnline()).toBe(true)
  expect(onOnline).toHaveBeenCalledOnce()
  happen()
  expect(onOnline).toHaveBeenCalledOnce()
})

it('asks the server while the browser says offline', () => {
  document.dispatchEvent(new Event('visibilitychange'))
  expect(askServer).toHaveBeenCalledOnce()
  expect(onlineManager.isOnline()).toBe(false)
})

it('believes an answer of the server more than the browser, unless it was asked before', async () => {
  let reply!: () => void
  const held = new Promise<void>((resolve) => (reply = resolve))
  server.use(
    http.get('*/api/tags', async () => {
      await held
      return HttpResponse.json([])
    }),
    http.get('*/api/languages', () => HttpResponse.json([])),
  )
  onlineManager.setOnline(true)
  const before = api.GET('/api/tags')
  await Promise.resolve()
  onlineManager.setOnline(false)
  reply()
  await before
  expect(onlineManager.isOnline()).toBe(false)
  await api.GET('/api/languages')
  expect(onlineManager.isOnline()).toBe(true)
})
