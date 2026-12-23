import { delay, http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { confirmSession, currentUserQuery, type User } from './current-user'
import { readSessionMarker, writeSessionMarker } from './session-marker'

const getMe = mockOperations.find((op) => op.operationId === 'getMe')!
const budi = getMe.responses[0]!.examples.budi as unknown as User

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => localStorage.clear())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  server.resetHandlers()
  writeSessionMarker(null)
})
afterAll(() => server.close())

function loggedIn() {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, budi)
  return client
}
const blocked = () => {
  throw new DOMException('penuh', 'QuotaExceededError')
}

it('removes a stale marker that cannot be replaced', () => {
  writeSessionMarker(1)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
  writeSessionMarker(budi.id)
  expect(readSessionMarker()).toBeNull()
  expect(localStorage.getItem('agam.session')).toBeNull()
})

it('stops trusting a stale marker that cannot be removed either, until a write succeeds', async () => {
  writeSessionMarker(1)
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked)
  writeSessionMarker(budi.id)
  expect(readSessionMarker()).toBeNull()
  server.use(http.get('*/api/auth/me', () => HttpResponse.json(budi)))
  await expect(confirmSession(loggedIn())).resolves.toBe(true)
  setItem.mockRestore()
  writeSessionMarker(budi.id)
  expect(readSessionMarker()).toBe(String(budi.id))
})

it('refuses a write when the marker is missing and the server cannot be reached', async () => {
  server.use(http.get('*/api/auth/me', () => HttpResponse.error()))
  await expect(confirmSession(loggedIn())).rejects.toMatchObject({ code: 'network_error' })
})

it.each([
  ['matching', String(budi.id)],
  ['missing', null],
])('succeeds on the second try after a request that hung (%s marker)', async (_, marker) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let calls = 0
  server.use(
    http.get('*/api/auth/me', async () => {
      calls += 1
      if (calls === 1) await delay('infinite')
      return HttpResponse.json(budi)
    }),
  )
  if (marker) localStorage.setItem('agam.session', marker)
  const client = loggedIn()
  void client.fetchQuery({ ...currentUserQuery, staleTime: 0 }).catch(() => {})
  const first = confirmSession(client).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(10_100)
  expect(await first).toMatchObject({ code: 'network_error' })
  vi.useRealTimers()
  await expect(confirmSession(client)).resolves.toBe(true)
})

it('gives up after ten seconds without an answer', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  server.use(
    http.get('*/api/auth/me', async () => {
      await delay('infinite')
      return HttpResponse.json(budi)
    }),
  )
  const settled = vi.fn()
  const result = confirmSession(loggedIn()).catch((error: unknown) => {
    settled()
    return error
  })
  await vi.advanceTimersByTimeAsync(9_900)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  expect(await result).toMatchObject({ code: 'network_error' })
})
