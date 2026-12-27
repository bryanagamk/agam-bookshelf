import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { confirmSession, currentUserQuery, endSession, startSession, type User } from './current-user'
import { readAccount, storeAccount, writeSessionMarker } from './session-marker'

const { examples } = mockOperations.find((op) => op.operationId === 'getMe')!.responses[0]!
const budi = examples.budi as unknown as User

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => localStorage.clear())
afterEach(() => {
  vi.useRealTimers()
  server.resetHandlers()
  endSession()
})
afterAll(() => server.close())

const answer = (reply: () => Response | Promise<Response>) =>
  server.use(http.get('*/api/auth/me', reply))
const noAnswer = () => answer(() => HttpResponse.error())
/** Aplikasi yang baru dibuka: cache kosong. */
const open = (client = createQueryClient()) =>
  client.fetchQuery({ ...currentUserQuery, staleTime: 0, retry: false })

it('keeps only what opening offline needs, and forgets it on logout', () => {
  startSession(createQueryClient(), budi)
  expect(JSON.parse(localStorage.getItem('agam.account')!)).toEqual({
    id: budi.id,
    display_name: budi.display_name,
    role: budi.role,
  })
  endSession()
  expect(localStorage.getItem('agam.account')).toBeNull()
})

it.each([
  ['the network fails', () => HttpResponse.error()],
  ['the server is down', () => new HttpResponse('<html>', { status: 502 })],
])('opens with the last account when %s, and replaces it by the answer later', async (_, reply) => {
  startSession(createQueryClient(), budi)
  answer(reply)
  const client = createQueryClient()
  expect(await open(client)).toMatchObject({ id: budi.id, email: '', unverified: true })
  answer(() => HttpResponse.json(budi))
  expect(await open(client)).toEqual(budi)
})

it('asks once more before it takes one failed answer for offline', async () => {
  startSession(createQueryClient(), budi)
  let calls = 0
  answer(() => (++calls === 1 ? new HttpResponse(null, { status: 503 }) : HttpResponse.json(budi)))
  expect(await open()).toEqual(budi)
  expect(calls).toBe(2)
})

it('does not wait longer than five seconds for the server', async () => {
  startSession(createQueryClient(), budi)
  answer(() => new Promise(() => {}))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const user = open()
  await vi.advanceTimersByTimeAsync(5_100)
  expect(await user).toMatchObject({ id: budi.id, unverified: true })
})

it('does not open with an account of which the session ended', async () => {
  startSession(createQueryClient(), budi)
  answer(() =>
    HttpResponse.json({ error: { code: 'unauthorized', message: 'Masuk dulu.' } }, { status: 401 }),
  )
  await expect(open()).rejects.toMatchObject({ status: 401 })
})

it('does not open with the account of before another tab switched', async () => {
  startSession(createQueryClient(), budi)
  writeSessionMarker(budi.id + 1)
  expect(readAccount()).toBeNull()
  noAnswer()
  await expect(open()).rejects.toMatchObject({ code: 'network_error' })
})

it.each(['', '{', '{"id":"1"}', '[]'])('ignores a damaged account: %s', (text) => {
  writeSessionMarker(1)
  localStorage.setItem('agam.account', text)
  expect(readAccount()).toBeNull()
})

it('never sends a change on the word of the stored account', async () => {
  storeAccount(budi)
  writeSessionMarker(budi.id)
  noAnswer()
  const client = createQueryClient()
  await open(client)
  localStorage.removeItem('agam.session')
  await expect(confirmSession(client)).rejects.toMatchObject({ code: 'network_error' })
})
