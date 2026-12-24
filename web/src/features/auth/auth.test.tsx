import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { createQueryClient } from '@/app/query-client'
import { connectSession } from '@/app/session'
import { toast } from '@/components/toast'
import { Toaster } from '@/components/Toaster'
import { resetMockState } from '@/mocks/handlers'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { currentUserQuery, endSession, startSession, type User } from './current-user'
import { RequireAdmin, RequireUser } from './guards'
import { Component as LoginPage } from './LoginPage'
import { resetPasswordSuggestion } from './password-suggestion'
import { PasswordSuggestion } from './PasswordSuggestion'
import { Component as ProfilePage } from './ProfilePage'

function response(operationId: string, status: number) {
  const op = mockOperations.find((item) => item.operationId === operationId)!
  return op.responses.find((item) => item.status === status)!
}
const me = (name: string) => response('getMe', 200).examples[name] as unknown as User
const reply = (operationId: string, status: number, headers?: HeadersInit) => () =>
  HttpResponse.json(Object.values(response(operationId, status).examples)[0] as object, {
    status,
    headers,
  })

function renderPage(path: string, user?: User) {
  const queryClient = createQueryClient()
  if (user) queryClient.setQueryData(currentUserQuery.queryKey, user)
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      {
        element: <RequireUser />,
        children: [
          { path: '/', element: <PasswordSuggestion /> },
          { path: '/profile', element: <ProfilePage /> },
          { element: <RequireAdmin />, children: [{ path: '/admin', element: <h1>Kelola</h1> }] },
        ],
      },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, queryClient }
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => resetPasswordSuggestion())
afterEach(() => {
  vi.useRealTimers()
  server.resetHandlers()
  resetMockState()
})
afterAll(() => server.close())

describe('login form', () => {
  const email = () => screen.getByLabelText<HTMLInputElement>('Email')
  const password = () => screen.getByLabelText<HTMLInputElement>('Kata sandi')
  const fill = () => {
    fireEvent.change(email(), { target: { value: 'budi@example.com' } })
    fireEvent.change(password(), { target: { value: 'rahasia' } })
  }

  beforeEach(() => server.use(http.get('*/api/auth/me', reply('getMe', 401))))

  it('asks for missing or malformed input without calling the server', async () => {
    const attempts = vi.fn()
    server.use(http.post('*/api/auth/login', attempts))
    renderPage('/login')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Masuk' }))
    expect(screen.getByText('Isi email Anda.')).toBeTruthy()
    expect(screen.getByText('Isi kata sandi Anda.')).toBeTruthy()
    expect(document.activeElement).toBe(email())
    await user.type(email(), 'budi')
    await user.type(password(), 'x{Enter}')
    expect(screen.getByText(/Tulis email lengkap/)).toBeTruthy()
    expect(attempts).not.toHaveBeenCalled()
  })

  it('reports wrong credentials and returns to the password', async () => {
    server.use(http.post('*/api/auth/login', reply('login', 401)))
    const { router } = renderPage('/login')
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    const alert = await screen.findByText('Email atau kata sandi salah.')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(document.activeElement).toBe(password())
    expect(router.state.location.pathname).toBe('/login')
  })

  it('counts down Retry-After and blocks attempts until it ends', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const attempts = vi.fn(reply('login', 429, { 'Retry-After': '90' }))
    server.use(http.post('*/api/auth/login', attempts))
    renderPage('/login')
    // Waktu mengisi formulir tidak ikut dihitung.
    vi.setSystemTime(Date.now() + 60_000)
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    const button = await screen.findByRole('button', { name: 'Coba lagi dalam 1:30' })
    expect(screen.getByText(/Terlalu banyak percobaan masuk/)).toBeTruthy()

    act(() => void vi.advanceTimersByTime(31_000))
    expect(button.textContent).toBe('Coba lagi dalam 0:59')
    fireEvent.submit(button.closest('form')!)
    expect(attempts).toHaveBeenCalledTimes(1)

    act(() => void vi.advanceTimersByTime(59_000))
    expect(button.textContent).toBe('Masuk')
    expect(screen.queryByText(/Terlalu banyak/)).toBeNull()
    server.use(http.post('*/api/auth/login', reply('login', 401)))
    fireEvent.click(button)
    await screen.findByText('Email atau kata sandi salah.')
  })

  it('shows that the server is busy and allows another attempt', async () => {
    const attempts = vi.fn(reply('login', 503, { 'Retry-After': '5' }))
    server.use(http.post('*/api/auth/login', attempts))
    renderPage('/login')
    fill()
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    const alert = await screen.findByText('Server sedang sibuk. Coba lagi sebentar lagi.')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(password().value).toBe('rahasia')
    fireEvent.click(screen.getByRole('button', { name: 'Masuk' }))
    await waitFor(() => expect(attempts).toHaveBeenCalledTimes(2))
  })

  it('reveals the password on request', async () => {
    renderPage('/login')
    const toggle = screen.getByRole('button', { name: 'Tampilkan kata sandi' })
    expect(password().type).toBe('password')
    await userEvent.click(toggle)
    expect(password().type).toBe('text')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
  })
})

describe('guards', () => {
  it('keeps readers out of admin pages', async () => {
    renderPage('/admin', me('budi'))
    expect(screen.getByRole('heading', { name: 'Khusus admin' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Kelola' })).toBeNull()
  })

  it('lets admins in', () => {
    renderPage('/admin', me('admin'))
    expect(screen.getByRole('heading', { name: 'Kelola' })).toBeTruthy()
  })

  it('offers a retry when the account cannot be loaded', async () => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json(null, { status: 418 })))
    renderPage('/profile')
    const retry = await screen.findByRole('button', { name: 'Coba lagi' })
    server.resetHandlers()
    await userEvent.click(retry)
    expect(await screen.findByRole('heading', { name: 'Profil' })).toBeTruthy()
  })
})

describe('notifications of the previous account', () => {
  const OLD = 'Disimpan ke “Rahasia Budi”'
  const budi = { ...me('reader'), id: 41 }
  const other = { ...budi, id: 42, display_name: 'Siti' }

  afterEach(async () => {
    toast.dismiss()
    // sonner menyimpannya di luar React, jadi bisa muncul lagi di test berikutnya.
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)))
  })

  it.each<[string, (page: ReturnType<typeof renderPage>) => unknown]>([
    ['someone signs in', ({ queryClient }) => startSession(queryClient, other)],
    ['the user signs out', () => endSession()],
    [
      'another tab switched accounts',
      ({ queryClient }) => {
        server.use(http.get('*/api/auth/me', () => HttpResponse.json(other)))
        return queryClient.fetchQuery({ ...currentUserQuery, staleTime: 0 })
      },
    ],
    [
      'the session expired',
      async ({ router, queryClient }) => {
        server.use(http.get('*/api/shelves', reply('getMe', 401)))
        const disconnect = connectSession(router, queryClient)
        await api.GET('/api/shelves')
        disconnect()
      },
    ],
  ])('close when %s', async (_when, change) => {
    const page = renderPage('/', budi)
    render(<Toaster />)
    act(() => {
      toast.success(OLD)
      toast.error(`Gagal. ${OLD}`)
    })
    await screen.findByText(OLD)
    // Di kartunya dan di region alert.
    expect(screen.getAllByText(`Gagal. ${OLD}`)).toHaveLength(2)
    await act(async () => void (await change(page)))
    // Lebih cepat dari notifikasi yang menutup sendiri.
    await waitFor(() => expect(screen.queryByText(/Rahasia Budi/)).toBeNull(), { timeout: 2000 })
  })
})

describe('password suggestion', () => {
  it('shows only for a password an admin chose, and stays closed', async () => {
    const { router } = renderPage('/', me('initialPassword'))
    expect(screen.getByRole('link', { name: 'Ganti kata sandi' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Tutup saran' }))
    expect(screen.queryByRole('link', { name: 'Ganti kata sandi' })).toBeNull()
    await act(() => router.navigate('/profile'))
    await act(() => router.navigate('/'))
    expect(screen.queryByRole('link', { name: 'Ganti kata sandi' })).toBeNull()
    expect(localStorage.getItem('agam.password-suggestion')).toBe('3')
  })

  it('is not shown to users who chose their own password', () => {
    renderPage('/', me('budi'))
    expect(screen.queryByRole('link', { name: 'Ganti kata sandi' })).toBeNull()
  })
})

describe('profile', () => {
  it('saves a trimmed display name and shows it everywhere', async () => {
    const sent = vi.fn()
    server.use(
      http.patch('*/api/auth/me', async ({ request }) => {
        const body = (await request.json()) as { display_name: string }
        sent(body)
        return HttpResponse.json({ ...me('budi'), ...body })
      }),
    )
    const { queryClient } = renderPage('/profile', me('budi'))
    const name = screen.getByLabelText('Nama tampilan')
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Simpan nama' }))
    await user.clear(name)
    expect(screen.getByText('Nama tidak boleh kosong.')).toBeTruthy()
    await user.type(name, '😀'.repeat(51))
    expect(screen.getByText('Nama paling panjang 50 karakter.')).toBeTruthy()
    expect(sent).not.toHaveBeenCalled()

    await user.clear(name)
    await user.type(name, ' Budi Santoso {Enter}')
    await waitFor(() =>
      expect(queryClient.getQueryData(currentUserQuery.queryKey)?.display_name).toBe(
        'Budi Santoso',
      ),
    )
    expect(sent.mock.calls).toEqual([[{ display_name: 'Budi Santoso' }]])
  })

  it('changes the password and drops the suggestion', async () => {
    const sent = vi.fn()
    server.use(
      http.patch('*/api/auth/me/password', async ({ request }) => {
        sent(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
    )
    const { queryClient } = renderPage('/profile', me('initialPassword'))
    const current = screen.getByLabelText<HTMLInputElement>('Kata sandi saat ini')
    const next = screen.getByLabelText<HTMLInputElement>('Kata sandi baru')
    const user = userEvent.setup()
    await user.type(current, 'dari-admin')
    await user.type(next, 'pendek{Enter}')
    expect(screen.getByText('Pakai minimal 8 karakter.')).toBeTruthy()
    expect(document.activeElement).toBe(next)
    expect(sent).not.toHaveBeenCalled()

    await user.type(next, '-tapi-cukup{Enter}')
    await waitFor(() =>
      expect(queryClient.getQueryData(currentUserQuery.queryKey)?.password_change_suggested).toBe(
        false,
      ),
    )
    expect(sent).toHaveBeenCalledWith({
      current_password: 'dari-admin',
      new_password: 'pendek-tapi-cukup',
    })
    expect(current.value + next.value).toBe('')
  })

  it('says how long the password form is locked, and keeps the user logged in', async () => {
    const attempts = vi.fn(reply('changeMyPassword', 429, { 'Retry-After': '900' }))
    server.use(http.patch('*/api/auth/me/password', attempts))
    const { router } = renderPage('/profile', me('budi'))
    await userEvent.type(await screen.findByLabelText('Kata sandi saat ini'), 'salah')
    await userEvent.type(screen.getByLabelText('Kata sandi baru'), 'lebih-rahasia-456{Enter}')
    expect(await screen.findByText(/terlalu sering salah\. Coba lagi setelah pukul/)).toBeTruthy()
    const button = screen.getByRole('button', { name: /^Coba lagi dalam 1[45]:/ })
    await userEvent.click(button)
    expect(attempts).toHaveBeenCalledOnce()
    expect(router.state.location.pathname).toBe('/profile')
  })

  it('shows that the server is busy without blaming the password', async () => {
    server.use(
      http.patch('*/api/auth/me/password', reply('changeMyPassword', 503, { 'Retry-After': '5' })),
    )
    const { router } = renderPage('/profile', me('budi'))
    const current = await screen.findByLabelText('Kata sandi saat ini')
    await userEvent.type(current, 'rahasia-budi-123')
    await userEvent.type(screen.getByLabelText('Kata sandi baru'), 'lebih-rahasia-456{Enter}')
    await screen.findByText('Server sedang sibuk. Coba lagi sebentar lagi.')
    expect(current.getAttribute('aria-invalid')).not.toBe('true')
    expect(screen.getByRole('button', { name: 'Ganti kata sandi' })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/profile')
  })

  it('points at the current password when it is wrong', async () => {
    server.use(http.patch('*/api/auth/me/password', reply('changeMyPassword', 422)))
    renderPage('/profile', me('budi'))
    const user = userEvent.setup()
    const current = screen.getByLabelText('Kata sandi saat ini')
    await user.type(current, 'salah')
    await user.type(screen.getByLabelText('Kata sandi baru'), 'cukup-panjang{Enter}')
    expect(await screen.findByText('Kata sandi saat ini salah.')).toBeTruthy()
    expect(document.activeElement).toBe(current)
    expect(current.getAttribute('aria-invalid')).toBe('true')
  })
})
