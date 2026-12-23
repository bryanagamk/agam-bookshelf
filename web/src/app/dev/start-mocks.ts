import { http, HttpResponse, type JsonBodyType } from 'msw'
import type { User } from '@/features/auth/current-user'
import { worker } from '@/mocks/browser'
import { mockOperations } from '@/mocks/handlers.generated'
import { catalogHandlers } from './mock-catalog'

/** JSON user yang sedang masuk, atau `keluar`. Kosong berarti Budi. */
const USER_KEY = 'agam.mock.user'
const LOGGED_OUT = 'keluar'
const WRONG_PASSWORD = 'salah'
const MAX_FAILURES = 5

function example(operationId: string, status: number, name?: string) {
  const op = mockOperations.find((item) => item.operationId === operationId)
  const response = op?.responses.find((item) => item.status === status)
  if (!response) throw new Error(`[mock] ${operationId} ${status} tidak ada di spec`)
  return (name ? response.examples[name] : Object.values(response.examples)[0]) as JsonBodyType
}

const users: Record<string, User> = {
  budi: example('getMe', 200, 'budi') as unknown as User,
  admin: example('getMe', 200, 'admin') as unknown as User,
  siti: example('getMe', 200, 'initialPassword') as unknown as User,
}

function currentUser(): User | null {
  const stored = sessionStorage.getItem(USER_KEY)
  if (stored === LOGGED_OUT) return null
  return stored ? (JSON.parse(stored) as User) : users.budi
}

const setUser = (user: User) => sessionStorage.setItem(USER_KEY, JSON.stringify(user))
const error = (operationId: string, status: number, headers?: HeadersInit) =>
  HttpResponse.json(example(operationId, status), { status, headers })

/**
 * Menjalankan MSW (`VITE_USE_MOCK=1`). User bawaan adalah Budi (reader); `/?mock_user=admin`,
 * `siti` (kata sandinya masih buatan admin), `budi`, atau `keluar` menggantinya di tab itu.
 * Di halaman login, email contoh memilih usernya dan kata sandi "salah" selalu ditolak.
 */
export async function startMocks(): Promise<void> {
  const wanted = new URLSearchParams(location.search).get('mock_user')
  if (wanted === LOGGED_OUT) sessionStorage.setItem(USER_KEY, LOGGED_OUT)
  else if (wanted && users[wanted]) setUser(users[wanted])

  let failures = 0
  worker.use(
    ...catalogHandlers(),
    http.get('*/api/auth/me', () => {
      const user = currentUser()
      return user ? HttpResponse.json(user) : error('getMe', 401)
    }),
    http.post('*/api/auth/login', async ({ request }) => {
      const body = (await request.json()) as { email: string; password: string }
      if (failures >= MAX_FAILURES) return error('login', 429, { 'Retry-After': '900' })
      if (body.password === WRONG_PASSWORD) {
        failures += 1
        return error('login', 401)
      }
      failures = 0
      const user = Object.values(users).find((item) => item.email === body.email) ?? users.budi
      setUser(user)
      return HttpResponse.json({ user })
    }),
    http.post('*/api/auth/logout', () => {
      sessionStorage.setItem(USER_KEY, LOGGED_OUT)
      return new HttpResponse(null, { status: 204 })
    }),
    http.patch('*/api/auth/me', async ({ request }) => {
      const user = currentUser()
      if (!user) return error('updateMe', 401)
      const updated = { ...user, ...((await request.json()) as Pick<User, 'display_name'>) }
      setUser(updated)
      return HttpResponse.json(updated)
    }),
    http.patch('*/api/auth/me/password', async ({ request }) => {
      const user = currentUser()
      if (!user) return error('changeMyPassword', 401)
      const body = (await request.json()) as { current_password: string }
      if (body.current_password === WRONG_PASSWORD) return error('changeMyPassword', 422)
      setUser({ ...user, password_change_suggested: false })
      return new HttpResponse(null, { status: 204 })
    }),
  )

  await worker.start({
    // Aset Vite memang tidak di-mock; panggilan API yang lolos berarti spec/mock belum lengkap.
    onUnhandledRequest(request, print) {
      if (new URL(request.url).pathname.startsWith('/api/')) print.error()
    },
  })
}
