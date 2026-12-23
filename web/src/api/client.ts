import createClient, { type Middleware } from 'openapi-fetch'
import { ApiError, isErrorEnvelope, toApiError } from './errors'
import type { paths } from './schema'

let onUnauthorized: (() => void) | null = null

/** Bertambah setiap kali user di tab ini berganti, supaya sisa request user sebelumnya dikenali. */
let session = 0
const startedIn = new WeakMap<Request, number>()
let confirmSession: (() => Promise<boolean>) | null = null

/** Setelah ini, respons dari request yang sudah berjalan ditolak dengan `session_changed`. */
export function beginSession(): void {
  session += 1
}

/** Dijalankan sebelum setiap request yang mengubah data; `false` membatalkannya. */
export function setSessionCheck(check: () => Promise<boolean>): () => void {
  confirmSession = check
  return () => {
    if (confirmSession === check) confirmSession = null
  }
}

const sessionChanged = () =>
  new ApiError({
    status: 401,
    code: 'session_changed',
    message: 'Akun di browser ini sudah berganti, jadi permintaan ini dibatalkan.',
  })

/** Didaftarkan sekali oleh app (lihat `app/session.ts`). Mengembalikan fungsi untuk melepasnya. */
export function setUnauthorizedHandler(handler: () => void): () => void {
  onUnauthorized = handler
  return () => {
    if (onUnauthorized === handler) onUnauthorized = null
  }
}

const LOGIN = '/api/auth/login'

const errorMiddleware: Middleware = {
  async onRequest({ request, schemaPath }) {
    startedIn.set(request, session)
    // Cookie dipakai bersama semua tab: tanpa ini, tab yang usang menulis ke akun orang lain.
    if (request.method === 'GET' || schemaPath === LOGIN) return
    const confirmed = confirmSession === null || (await confirmSession())
    if (!confirmed || startedIn.get(request) !== session) throw sessionChanged()
  },
  async onResponse({ request, response, schemaPath }) {
    // Login justru memulai sesi baru, jadi jawabannya selalu berlaku.
    if (schemaPath === LOGIN) return
    // Hanya session yang hilang/kedaluwarsa; 401 lain punya kode sendiri.
    const body: unknown =
      response.status === 401
        ? await response
            .clone()
            .json()
            .catch(() => null)
        : null
    if (startedIn.get(request) !== session) throw sessionChanged()
    if (isErrorEnvelope(body) && body.error.code === 'unauthorized') onUnauthorized?.()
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
