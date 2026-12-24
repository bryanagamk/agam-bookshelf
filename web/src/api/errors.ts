import type { components } from './schema'

export type ApiErrorCode = components['schemas']['ErrorCode']

/** Kode tambahan di sisi client untuk kegagalan yang tidak punya envelope error dari server. */
export type ClientErrorCode = 'network_error' | 'session_changed' | 'unknown_error'

export const networkError = () =>
  new ApiError({
    status: 0,
    code: 'network_error',
    message: 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda.',
  })

/** Tunggu yang lebih lama dari ini bukan nilai yang masuk akal. */
const MAX_RETRY_AFTER_SECONDS = 24 * 60 * 60

const FALLBACK_MESSAGE = 'Terjadi kesalahan yang tidak terduga. Coba lagi.'

interface ApiErrorInit {
  status: number
  code: ApiErrorCode | ClientErrorCode
  message: string
  details?: Record<string, unknown>
  retryAfterSeconds?: number
}

/**
 * Satu-satunya bentuk error yang dilempar API client. Bercabanglah pada `code`, jangan pada
 * `message` (docs/api-conventions.md §3). `status` 0 berarti server tidak terjangkau.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: ApiErrorCode | ClientErrorCode
  readonly details?: Record<string, unknown>
  /** Dari header `Retry-After` (429, 503); selalu > 0. */
  readonly retryAfterSeconds?: number

  constructor(init: ApiErrorInit) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.details = init.details
    this.retryAfterSeconds = init.retryAfterSeconds
  }
}

export function isErrorEnvelope(body: unknown): body is components['schemas']['Error'] {
  if (typeof body !== 'object' || body === null || !('error' in body)) return false
  const { error } = body
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    'message' in error &&
    typeof error.message === 'string'
  )
}

/** Mengubah respons gagal menjadi `ApiError`, termasuk saat body bukan envelope (mis. HTML dari proxy). */
export function toApiError(response: Response, body: unknown): ApiError {
  const retryAfter = Number(response.headers.get('Retry-After') ?? NaN)
  const retryAfterSeconds =
    retryAfter > 0 && retryAfter <= MAX_RETRY_AFTER_SECONDS ? retryAfter : undefined
  if (isErrorEnvelope(body)) {
    return new ApiError({ status: response.status, ...body.error, retryAfterSeconds })
  }
  return new ApiError({
    status: response.status,
    code: 'unknown_error',
    message: FALLBACK_MESSAGE,
    retryAfterSeconds,
  })
}

/** Teks yang aman ditampilkan ke user untuk error apa pun. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : FALLBACK_MESSAGE
}
