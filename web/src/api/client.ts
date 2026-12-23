import createClient, { type Middleware } from 'openapi-fetch'
import { ApiError, isErrorEnvelope, toApiError } from './errors'
import type { paths } from './schema'

let onUnauthorized: (() => void) | null = null

/** Bertambah setiap login, supaya 401 dari request yang lebih lama bisa dikenali. */
let session = 0
const startedIn = new WeakMap<Request, number>()

/** Panggil setelah login berhasil: 401 dari request yang dimulai sebelumnya tidak berlaku lagi. */
export function markLoggedIn(): void {
  session += 1
}

/** Didaftarkan sekali oleh app (lihat `app/session.ts`). Mengembalikan fungsi untuk melepasnya. */
export function setUnauthorizedHandler(handler: () => void): () => void {
  onUnauthorized = handler
  return () => {
    if (onUnauthorized === handler) onUnauthorized = null
  }
}

const errorMiddleware: Middleware = {
  onRequest({ request }) {
    startedIn.set(request, session)
  },
  async onResponse({ request, response }) {
    if (response.status !== 401) return
    // Hanya session yang hilang/kedaluwarsa. Login salah juga 401, tetapi `invalid_credentials`.
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null)
    if (!isErrorEnvelope(body) || body.error.code !== 'unauthorized') return
    if (startedIn.get(request) === session) onUnauthorized?.()
  },
  onError({ error }) {
    // Pembatalan (unmount, query diganti) bukan kegagalan jaringan.
    if (error instanceof Error && error.name === 'AbortError') return
    return new ApiError({
      status: 0,
      code: 'network_error',
      message: 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda.',
    })
  },
}

/** Client bertipe dari `api/openapi.yaml`. Pakai bersama `unwrap()` di queryFn/mutationFn. */
export const api = createClient<paths>({
  baseUrl: globalThis.location?.origin ?? '',
  // Dibaca saat request, bukan saat import, supaya MSW (yang mengganti fetch) ikut terpakai di test.
  fetch: (request) => globalThis.fetch(request),
})
api.use(errorMiddleware)

/**
 * Mengambil `data` atau melempar `ApiError`, sesuai kebutuhan TanStack Query:
 * `queryFn: ({ signal }) => unwrap(api.GET('/api/books', { signal }))`.
 */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call
  if (!response.ok) throw toApiError(response, error)
  return data as T
}
