import { onlineManager } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { server } from '@/mocks/node'
import { watchConnection } from './connection'

let onLine: boolean
let stop: () => void
const askServer = vi.fn<() => Promise<number>>()
const onOnline = vi.fn()

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => onLine)
  window.addEventListener('online', onOnline)
  askServer.mockRejectedValue(new TypeError('Failed to fetch'))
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

const show = () => document.dispatchEvent(new Event('visibilitychange'))
const settled = () => new Promise((resolve) => setTimeout(resolve))

it('asks the server while the browser says offline, once at a time', async () => {
  show()
  show()
  expect(askServer).toHaveBeenCalledOnce()
  await settled()
  expect(onlineManager.isOnline()).toBe(false)
  askServer.mockResolvedValue(200)
  show()
  await settled()
  expect(onlineManager.isOnline()).toBe(true)
})

it('does not call itself offline before the server has failed to answer', async () => {
  onlineManager.setOnline(true)
  const changes: boolean[] = []
  const unsubscribe = onlineManager.subscribe((isOnline) => changes.push(isOnline))
  // The browser is wrong, or a deploy is on its way.
  for (const status of [200, 503]) {
    askServer.mockResolvedValue(status)
    show()
    await settled()
  }
  expect(changes).toEqual([])
  expect(onOnline).not.toHaveBeenCalled()
  askServer.mockRejectedValue(new TypeError('Failed to fetch'))
  show()
  await settled()
  expect(changes).toEqual([false])
  unsubscribe()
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
