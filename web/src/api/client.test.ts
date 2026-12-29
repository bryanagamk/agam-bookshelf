import { http, HttpResponse } from 'msw'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vitest'
import { resetMockState } from '@/mocks/handlers'
import { server } from '@/mocks/node'
import { api, setUnauthorizedHandler, unwrap } from './client'
import { ApiError, errorMessage } from './errors'
import type { components } from './schema'

const credentials = { email: 'budi@example.com', password: 'salah' }
const onUnauthorized = vi.fn()

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => void setUnauthorizedHandler(onUnauthorized))
afterEach(() => {
  server.resetHandlers()
  resetMockState()
  onUnauthorized.mockClear()
})
afterAll(() => server.close())

function failure(call: Promise<unknown>): Promise<ApiError> {
  return call.then(
    () => Promise.reject(new Error('seharusnya gagal')),
    (error: ApiError) => error,
  )
}

describe('API client', () => {
  it('returns typed data', async () => {
    const user = await unwrap(api.GET('/api/auth/me'))
    expectTypeOf(user).toEqualTypeOf<components['schemas']['User']>()
    expect(user.display_name).toBe('Budi')
  })

  it('resolves for responses without a body', async () => {
    await expect(unwrap(api.POST('/api/auth/logout'))).resolves.toBeUndefined()
  })

  it('reports an expired session (401 unauthorized)', async () => {
    await unwrap(api.POST('/api/auth/logout'))
    const error = await failure(unwrap(api.GET('/api/auth/me')))
    expect(error).toMatchObject({ status: 401, code: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('does not treat wrong login credentials as an expired session', async () => {
    const error = await failure(
      unwrap(
        api.POST('/api/auth/login', { body: credentials, headers: { 'x-mock-status': '401' } }),
      ),
    )
    expect(error).toMatchObject({ status: 401, code: 'invalid_credentials' })
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('exposes Retry-After on 429', async () => {
    const error = await failure(
      unwrap(
        api.POST('/api/auth/login', { body: credentials, headers: { 'x-mock-status': '429' } }),
      ),
    )
    expect(error).toMatchObject({ code: 'rate_limited', retryAfterSeconds: 900 })
  })

  it.each(['-5', '0', 'abc', '99999999999999', 'Wed, 23 Dec 2026 10:00:00 GMT'])(
    'ignores an unusable Retry-After (%s)',
    async (value) => {
      server.use(
        http.post('*/api/auth/login', () =>
          HttpResponse.json(
            { error: { code: 'rate_limited', message: 'x' } },
            { status: 429, headers: { 'Retry-After': value } },
          ),
        ),
      )
      const error = await failure(unwrap(api.POST('/api/auth/login', { body: credentials })))
      expect(error.code).toBe('rate_limited')
      expect(error.retryAfterSeconds).toBeUndefined()
    },
  )

  it('handles error bodies that are not our envelope', async () => {
    server.use(
      http.get('*/api/auth/me', () => HttpResponse.html('<h1>Bad gateway</h1>', { status: 502 })),
    )
    const error = await failure(unwrap(api.GET('/api/auth/me')))
    expect(error).toMatchObject({ status: 502, code: 'unknown_error' })
    expect(errorMessage(error)).not.toContain('<h1>')
  })

  it('handles error responses with an empty body', async () => {
    server.use(
      http.get(
        '*/api/auth/me',
        () => new HttpResponse(null, { status: 500, headers: { 'Content-Length': '0' } }),
      ),
    )
    expect(await failure(unwrap(api.GET('/api/auth/me')))).toMatchObject({ status: 500 })
  })

  it('turns an answer that stops halfway into a network failure when its time is over', async () => {
    // Like Chromium: the signal also ends the reading of the body, but its reason is not told.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (request) => {
      const { signal } = request as Request
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":'))
          signal.addEventListener('abort', () => controller.error(new DOMException('', 'AbortError')))
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'application/json' } })
    })
    const signal = AbortSignal.timeout(100)
    const late = unwrap(api.GET('/api/auth/me', { signal }), signal)
    expect(await failure(late)).toMatchObject({ status: 0, code: 'network_error' })

    const reader = new AbortController()
    const left = unwrap(api.GET('/api/auth/me', { signal: reader.signal }), reader.signal)
    setTimeout(() => reader.abort(), 100)
    expect((await failure(left)).name).toBe('AbortError')
    vi.restoreAllMocks()
  })

  it('turns network failures into ApiError but lets aborts through', async () => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.error()))
    const offline = await failure(unwrap(api.GET('/api/auth/me')))
    expect(offline).toMatchObject({ status: 0, code: 'network_error' })

    const aborted = await failure(unwrap(api.GET('/api/auth/me', { signal: AbortSignal.abort() })))
    expect(aborted).not.toBeInstanceOf(ApiError)
    expect(aborted.name).toBe('AbortError')
  })
})
