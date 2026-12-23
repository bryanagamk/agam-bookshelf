import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import { resetMockState } from '@/mocks/handlers'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'

function example(operationId: string, status: number, name?: string) {
  const op = mockOperations.find((item) => item.operationId === operationId)!
  const { examples } = op.responses.find((item) => item.status === status)!
  return (name ? examples[name] : Object.values(examples)[0]) as Record<string, unknown>
}

const UNAUTHORIZED = () => HttpResponse.json(example('getMe', 401), { status: 401 })

/** `<App />` yang sebenarnya: router dan `connectSession` dibuat saat modulnya dimuat. */
async function renderApp(path: string) {
  window.history.replaceState(null, '', path)
  vi.resetModules()
  const { default: App } = await import('../App')
  render(<App />)
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name }, { timeout: 5000 })
const here = () => location.pathname + location.search + location.hash

async function logIn(password = 'rahasia-budi-123') {
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Email'), 'budi@example.com')
  await user.type(screen.getByLabelText('Kata sandi'), password)
  await user.keyboard('{Enter}')
  return user
}

beforeAll(async () => {
  vi.stubGlobal('scrollTo', () => {})
  server.listen({ onUnhandledRequest: 'error' })
})
beforeEach(() => localStorage.clear())
afterEach(() => {
  server.resetHandlers()
  resetMockState()
})
afterAll(() => server.close())

describe('session in <App />', () => {
  it('sends a visitor to login and back to the page they asked for', async () => {
    await api.POST('/api/auth/logout')
    await renderApp('/shelves/1?q=a#x')
    await heading('Masuk')
    expect(here()).toBe(`/login?next=${encodeURIComponent('/shelves/1?q=a#x')}`)
    expect(screen.queryByText(/Sesi Anda sudah berakhir/)).toBeNull()

    await logIn()
    await heading('Isi rak')
    expect(here()).toBe('/shelves/1?q=a#x')
  })

  it('never leaves the site after login', async () => {
    await api.POST('/api/auth/logout')
    await renderApp('/login?next=//evil.example/x')
    await heading('Masuk')
    await logIn()
    await heading('Katalog')
    expect(here()).toBe('/')
  })

  it('says so when the session expired while in use', async () => {
    await renderApp('/profile')
    await heading('Profil')
    await api.POST('/api/auth/logout')
    const user = userEvent.setup()
    const name = screen.getByLabelText('Nama tampilan')
    server.use(http.patch('*/api/auth/me', UNAUTHORIZED))
    await user.type(name, ' Baru{Enter}')
    await heading('Masuk')
    expect(screen.getByText(/Sesi Anda sudah berakhir/)).toBeTruthy()
  })

  it('keeps a user logged in when a request from before the login answers 401 late', async () => {
    await api.POST('/api/auth/logout')
    let answer!: () => void
    const held = new Promise<void>((resolve) => (answer = resolve))
    server.use(
      http.get('*/api/tags', async () => {
        await held
        return UNAUTHORIZED()
      }),
    )
    await renderApp('/login')
    await heading('Masuk')
    // Client yang sama dengan yang dipakai App (modul di-reset di renderApp).
    const { api: appApi } = await import('@/api/client')
    const late = appApi.GET('/api/tags')
    await logIn()
    await heading('Katalog')
    // Tanpa ini halaman login akan langsung meneruskan user kembali, dan salah keluar tidak terlihat.
    server.use(http.get('*/api/auth/me', UNAUTHORIZED))
    await act(async () => {
      answer()
      expect((await late).response.status).toBe(401)
      await delay(200)
    })
    expect(here()).toBe('/')
    expect(screen.getByRole('heading', { level: 1, name: 'Katalog' })).toBeTruthy()

    // Pembanding: 401 dari request yang dimulai setelah login tetap mengeluarkan user.
    await act(() => appApi.GET('/api/tags'))
    await heading('Masuk')
  })

  it('skips the login page for someone already logged in', async () => {
    await renderApp('/login?next=/shelves')
    await heading('Rak')
  })

  it('logs out from the account menu and shows nothing of the previous user', async () => {
    await renderApp('/shelves')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Akun Budi' }, { timeout: 5000 }))
    await user.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    await heading('Masuk')
    expect(here()).toBe('/login')

    // User berikutnya: `getMe`-nya sengaja lambat, jadi sisa cache Budi akan terlihat.
    server.use(
      http.post('*/api/auth/login', () => HttpResponse.json(example('login', 200, 'initialPassword'))),
      http.get('*/api/auth/me', async () => {
        await delay(300)
        return HttpResponse.json(example('getMe', 200, 'initialPassword'))
      }),
    )
    await logIn()
    await screen.findByRole('button', { name: 'Akun Siti Rahma' })
    expect(screen.queryByRole('button', { name: 'Akun Budi' })).toBeNull()
  })

  it('stays logged in and says so when logging out fails', async () => {
    server.use(http.post('*/api/auth/logout', () => HttpResponse.error()))
    await renderApp('/shelves')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Akun Budi' }, { timeout: 5000 }))
    await user.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    await waitFor(() =>
      expect(screen.getAllByRole('alert').some((el) => /Belum keluar/.test(el.textContent))).toBe(true),
    )
    expect(here()).toBe('/shelves')
  })
})
