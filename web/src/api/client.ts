import { onlineManager } from '@tanstack/react-query'
import createClient, { type Middleware } from 'openapi-fetch'
import { markOnline } from '@/lib/connection'
import { ApiError, isErrorEnvelope, networkError, toApiError } from './errors'
import type { paths } from './schema'

let onUnauthorized: (() => void) | null = null

/** Bertambah setiap kali user di tab ini berganti, supaya sisa request user sebelumnya dikenali. */
let session = 0
const startedIn = new WeakMap<Request, number>()
/** Dimulai saat offline. Jawaban atas yang lebih lama tidak membuktikan apa-apa tentang sekarang. */
const startedOffline = new WeakSet<Request>()
let confirmSession: (() => Promise<boolean>) | null = null

/** Setelah ini, respons dari request yang sudah berjalan ditolak dengan `session_changed`. */
export function beginSession(): void {
  session += 1
}

/** Dijalankan sebelum setiap request yang mengubah data; `false` atau error membatalkannya. */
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

/** Memulai sesi baru, apa pun sesi sebelumnya. */
const STARTS_SESSION = new Set(['/api/auth/login', '/api/invitations/accept'])

const errorMiddleware: Middleware = {
  async onRequest({ request, schemaPath }) {
    startedIn.set(request, session)
    if (!onlineManager.isOnline()) startedOffline.add(request)
    // Cookie dipakai bersama semua tab: tanpa ini, tab yang usang menulis ke akun orang lain.
    if (request.method === 'GET' || STARTS_SESSION.has(schemaPath)) return
    const confirmed = confirmSession === null || (await confirmSession())
    if (!confirmed || startedIn.get(request) !== session) throw sessionChanged()
  },
  async onResponse({ request, response, schemaPath }) {
    if (response.status < 500 && startedOffline.has(request)) markOnline()
    // Jawabannya selalu berlaku.
    if (STARTS_SESSION.has(schemaPath)) return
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
    return networkError()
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
 *
 * Yang memberi batas waktu mengirim `signal`-nya juga ke sini. Bila header-nya sampai tetapi isinya
 * macet, `onError` tidak melihatnya, dan galat dari Chromium sama dengan pembatalan: `AbortError`.
 */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
  signal?: AbortSignal,
): Promise<T> {
  const { data, error, response } = await call.catch((reason: unknown) => {
    const isLate = (signal?.reason as Error | undefined)?.name === 'TimeoutError'
    if (isLate && !(reason instanceof ApiError)) throw networkError()
    throw reason
  })
  if (!response.ok) throw toApiError(response, error)
  return data as T
}
