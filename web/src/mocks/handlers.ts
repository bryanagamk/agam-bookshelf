import { http, HttpResponse, type HttpHandler, type JsonBodyType } from 'msw'
import { mockOperations } from './handlers.generated'
import type { MockOperation, MockResponse } from './types'

/**
 * MSW handlers for every operation in `api/openapi.yaml`.
 *
 * Each handler answers with the operation's spec example and sets `x-mock-operation:
 * <operationId>`. Scenario selection, per request:
 * - status:  header `x-mock-status: 404`  or query `?__mock_status=404`
 * - example: header `x-mock-example: name` or query `?__mock_example=name`
 *   (example names are the keys under `examples:` in the spec, e.g. `skippedDuplicate`).
 * Without a selector the documented success status (201 if present, else the lowest 2xx/3xx)
 * and its first example are returned.
 *
 * A small stateful layer (`overrideHandlers`) runs first. Overrides only act when **no**
 * selector is present; otherwise (and whenever they return nothing) the request falls through
 * to the generated handlers.
 */

export const MOCK_STATUS_HEADER = 'x-mock-status'
export const MOCK_EXAMPLE_HEADER = 'x-mock-example'
export const MOCK_OPERATION_HEADER = 'x-mock-operation'

/** Same-origin sample assets served by the Vite dev server only (see `mockPublic` in vite.config.ts). */
export const MOCK_SAMPLE_PDF_URL = '/mock-assets/sample.pdf'
export const MOCK_SAMPLE_COVER_URL = '/mock-assets/cover.jpg'

function selector(request: Request, header: string, query: string): string | null {
  return request.headers.get(header) ?? new URL(request.url).searchParams.get(query)
}

function hasSelector(request: Request): boolean {
  return (
    selector(request, MOCK_STATUS_HEADER, '__mock_status') !== null ||
    selector(request, MOCK_EXAMPLE_HEADER, '__mock_example') !== null
  )
}

export function pickResponse(op: MockOperation, request: Request): MockResponse {
  const wanted = Number(selector(request, MOCK_STATUS_HEADER, '__mock_status') ?? op.defaultStatus)
  const res = op.responses.find((r) => r.status === wanted)
  if (!res) {
    throw new Error(`[msw] ${op.operationId} has no documented ${wanted} response`)
  }
  return res
}

export function toHttpResponse(
  op: MockOperation,
  res: MockResponse,
  exampleName?: string | null,
  extraHeaders: Record<string, string> = {},
): Response {
  const init = {
    status: res.status,
    headers: { ...res.headers, ...extraHeaders, [MOCK_OPERATION_HEADER]: op.operationId },
  }
  if (res.contentType === null) return new HttpResponse(null, init)
  const names = Object.keys(res.examples)
  const name = exampleName && exampleName in res.examples ? exampleName : names[0]
  const body = name === undefined ? null : res.examples[name]
  if (res.contentType === 'application/json') return HttpResponse.json(body as JsonBodyType, init)
  return new HttpResponse(typeof body === 'string' ? body : JSON.stringify(body), init)
}

function respond(op: MockOperation, request: Request): Response {
  const res = pickResponse(op, request)
  return toHttpResponse(op, res, selector(request, MOCK_EXAMPLE_HEADER, '__mock_example'))
}

export function createGeneratedHandlers(ops: MockOperation[] = mockOperations): HttpHandler[] {
  return ops.map((op) => http[op.method](op.mswPath, ({ request }) => respond(op, request)))
}

function operation(operationId: MockOperation['operationId']): MockOperation {
  const op = mockOperations.find((o) => o.operationId === operationId)
  if (!op) throw new Error(`[msw] unknown operation ${operationId}`)
  return op
}

function documented(op: MockOperation, status: number): MockResponse {
  const res = op.responses.find((r) => r.status === status)
  if (!res) throw new Error(`[msw] ${op.operationId} has no documented ${status} response`)
  return res
}

// ---- Stateful / dev-friendly overrides ------------------------------------------------------
// Session: starts logged in (as Budi, the sample current user). `logout` → `getMe` answers 401
// until the next `login`, so the 401 interceptor / login redirect can be exercised with mocks.
// File & cover: redirect to the bundled sample assets so the reader (FE-2) works on mocks.

const state = { loggedIn: true }

export function resetMockState(): void {
  state.loggedIn = true
}

const login = operation('login')
const logout = operation('logout')
const getMe = operation('getMe')
const getBookFile = operation('getBookFile')
const getBookCover = operation('getBookCover')

export const overrideHandlers: HttpHandler[] = [
  http.post(login.mswPath, ({ request }) => {
    if (!hasSelector(request)) state.loggedIn = true
  }),
  http.post(logout.mswPath, ({ request }) => {
    if (!hasSelector(request)) state.loggedIn = false
  }),
  http.get(getMe.mswPath, ({ request }) => {
    if (state.loggedIn || hasSelector(request)) return
    return toHttpResponse(getMe, documented(getMe, 401))
  }),
  http.get(getBookFile.mswPath, ({ request }) => {
    if (hasSelector(request)) return
    return toHttpResponse(getBookFile, documented(getBookFile, 302), null, {
      Location: MOCK_SAMPLE_PDF_URL,
    })
  }),
  http.get(getBookCover.mswPath, ({ request }) => {
    if (hasSelector(request)) return
    return toHttpResponse(getBookCover, documented(getBookCover, 302), null, {
      Location: MOCK_SAMPLE_COVER_URL,
    })
  }),
]

export const handlers: HttpHandler[] = [...overrideHandlers, ...createGeneratedHandlers()]
