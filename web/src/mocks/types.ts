import type { operations } from '@/api/schema'

export type HttpMethod = 'get' | 'put' | 'post' | 'patch' | 'delete'

/** One documented response of an operation, with its spec examples. */
export interface MockResponse {
  status: number
  /** `null` for responses without a body (204, 302). */
  contentType: string | null
  /** Response headers that have an `example` in the spec (Location, Retry-After, …). */
  headers: Record<string, string>
  /** Named examples (`default` when the spec uses a single `example`). Empty for bodiless responses. */
  examples: Record<string, unknown>
}

/** Mock data for one OpenAPI operation, generated from the bundled spec. */
export interface MockOperation {
  operationId: keyof operations
  method: HttpMethod
  /** Path as written in the spec, e.g. `/api/books/{bookId}`. */
  path: string
  /** MSW path pattern: `*` (any origin) followed by e.g. `/api/books/:bookId`. */
  mswPath: string
  /** Status returned when no `x-mock-status` override is given. */
  defaultStatus: number
  responses: MockResponse[]
}
