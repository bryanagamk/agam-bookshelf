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

  // Kelola pengguna: perubahannya bertahan sampai halaman dimuat ulang.
  let members = Object.values(users).map((user) => ({ ...user }))
  const member = (id: unknown) => members.find((user) => user.id === Number(id))
  const isLastAdmin = (user: User) =>
    user.role === 'admin' && members.filter(({ role }) => role === 'admin').length === 1

  let invitations: { id: number; label: string; expires_at: string; created_at: string }[] = []
  let failures = 0
  worker.use(
    ...catalogHandlers(() => currentUser()?.role === 'admin'),
    http.get('*/api/users', () =>
      HttpResponse.json({ items: [...members].sort((a, b) => a.id - b.id), next_cursor: null }),
    ),
    http.post('*/api/users', async ({ request }) => {
      const body = (await request.json()) as Partial<User> & { email: string }
      const email = body.email.toLowerCase()
      if (members.some((user) => user.email === email)) return error('createUser', 409)
      const user: User = {
        email,
        role: body.role ?? 'reader',
        display_name: body.display_name ?? email.split('@')[0]!,
        id: Math.max(...members.map(({ id }) => id)) + 1,
        password_change_suggested: true,
        created_at: new Date().toISOString(),
      }
      members.push(user)
      return HttpResponse.json(user, { status: 201 })
    }),
    http.patch('*/api/users/:userId', async ({ params, request }) => {
      const user = member(params.userId)
      if (!user) return error('updateUser', 404)
      const change = (await request.json()) as Partial<User>
      if (change.role && change.role !== 'admin' && isLastAdmin(user)) return error('updateUser', 409)
      Object.assign(user, change)
      if (user.id === currentUser()?.id) setUser(user)
      return HttpResponse.json(user)
    }),
    http.post('*/api/users/:userId/reset-password', ({ params }) => {
      const user = member(params.userId)
      if (!user) return error('resetUserPassword', 404)
      user.password_change_suggested = true
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('*/api/users/:userId', ({ params }) => {
      const user = member(params.userId)
      if (!user) return error('deleteUser', 404)
      if (isLastAdmin(user)) return error('deleteUser', 409)
      members = members.filter((other) => other !== user)
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('*/api/invitations', () => HttpResponse.json({ items: invitations })),
    http.post('*/api/invitations', async ({ request }) => {
      const { label = '' } = (await request.json()) as { label?: string }
      const now = Date.now()
      const invitation = {
        id: now,
        label,
        created_at: new Date(now).toISOString(),
        expires_at: new Date(now + 7 * 86_400_000).toISOString(),
      }
      invitations = [invitation, ...invitations]
      return HttpResponse.json({ ...invitation, token: `CONTOH${now}` }, { status: 201 })
    }),
    http.delete('*/api/invitations/:id', ({ params }) => {
      invitations = invitations.filter(({ id }) => id !== Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
    http.post('*/api/invitations/accept', () => {
      const answer = example('acceptInvitation', 201) as unknown as { user: User }
      setUser(answer.user)
      return HttpResponse.json(answer, { status: 201 })
    }),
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
