import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api/client'
import type { BookDetail } from '@/features/book/queries'
import { beginBook, booksOf, removeUser, writeChunk } from '@/features/offline/library'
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

const heading = (name: string) => screen.findByRole('heading', { level: 1, name })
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
afterAll(async () => {
  server.close()
  // sonner membuang notifikasi yang ditutup 200 ms kemudian, tanpa membatalkannya saat dilepas.
  await new Promise((resolve) => setTimeout(resolve, 300))
})

describe('session in <App />', () => {
  it('sends a visitor to login and back to the page they asked for', async () => {
    await api.POST('/api/auth/logout')
    await renderApp('/shelves/1?q=a#x')
    await heading('Masuk')
    expect(here()).toBe(`/login?next=${encodeURIComponent('/shelves/1?q=a#x')}`)
    expect(screen.queryByText(/Sesi Anda sudah berakhir/)).toBeNull()

    await logIn()
    await heading('Favorit')
    expect(here()).toBe('/shelves/1?q=a#x')
  })

  it('asks for the shelves only once someone is logged in', async () => {
    await api.POST('/api/auth/logout')
    const shelves = vi.fn(UNAUTHORIZED)
    server.use(http.get('*/api/shelves', shelves))
    await renderApp('/profile')
    await heading('Masuk')
    expect(shelves).not.toHaveBeenCalled()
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
      await expect(late).rejects.toMatchObject({ code: 'session_changed' })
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
    await user.click(await screen.findByRole('button', { name: 'Akun Budi' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    await heading('Masuk')
    expect(here()).toBe('/login')

    // User berikutnya: `getMe`-nya sengaja lambat, jadi sisa cache Budi akan terlihat.
    server.use(
      http.post('*/api/auth/login', () =>
        HttpResponse.json(example('login', 200, 'initialPassword')),
      ),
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
    await user.click(await screen.findByRole('button', { name: 'Akun Budi' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    await waitFor(() =>
      expect(screen.getAllByRole('alert').some((el) => /Belum keluar\. Keluar butuh internet/.test(el.textContent))).toBe(
        true,
      ),
    )
    expect(here()).toBe('/shelves')
  })

  describe('without the answer to "Keluar"', () => {
    const POSITIONS = 'agam.reader.progress.2'
    const book = { ...example('getBook', 200), id: 42, file_size_bytes: 8 } as unknown as BookDetail
    const read = (page: number) => ({
      42: { page, percentage: 1, client_updated_at: '2026-12-01T00:00:00Z' },
    })
    let isSignedIn: boolean
    beforeEach(async () => {
      isSignedIn = true
      const refused = () =>
        HttpResponse.json({ error: { code: 'unauthorized', message: 'Masuk dulu.' } }, { status: 401 })
      server.use(
        http.get('*/api/auth/me', () =>
          isSignedIn ? HttpResponse.json(example('getMe', 200, 'budi')) : refused(),
        ),
        // So that something stays in the queue.
        http.put('*/api/books/:id/progress', () => new HttpResponse(null, { status: 503 })),
      )
      await writeChunk(await beginBook(2, book), new ArrayBuffer(8))
      localStorage.setItem(POSITIONS, JSON.stringify(read(5)))
    })
    afterEach(() => removeUser(2))

    async function leave(endsSession: boolean) {
      server.use(
        http.post('*/api/auth/logout', () => {
          isSignedIn = !endsSession
          return HttpResponse.error()
        }),
      )
      await renderApp('/shelves')
      await userEvent.click(await screen.findByRole('button', { name: /Akun Budi/ }))
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
      await userEvent.click(await screen.findByRole('button', { name: 'Tetap keluar' }))
      await waitFor(() => expect(screen.getAllByText(/Belum keluar/).length).toBeGreaterThan(0))
    }
    const lookAgain = () =>
      act(async () => void document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))

    it('removes the books and the queue once the session turns out to have ended', async () => {
      await leave(true)
      expect(await booksOf(2)).toHaveLength(1)
      await lookAgain()
      await heading('Masuk')
      await waitFor(async () => expect(await booksOf(2)).toEqual([]))
      expect(localStorage.getItem(POSITIONS)).toBeNull()
      expect(localStorage.getItem('agam.leaving')).toBeNull()
    })

    it('but keeps what was added since, which nobody agreed to lose', async () => {
      await leave(true)
      localStorage.setItem(POSITIONS, JSON.stringify(read(6)))
      await lookAgain()
      await heading('Masuk')
      await waitFor(async () => expect(await booksOf(2)).toEqual([]))
      expect(localStorage.getItem(POSITIONS)).toContain('"page":6')
    })

    it('keeps all of it when the session goes on, also when that expires later', async () => {
      await leave(false)
      await lookAgain()
      await waitFor(() => expect(localStorage.getItem('agam.leaving')).toBeNull())
      isSignedIn = false
      await lookAgain()
      await heading('Masuk')
      await act(() => delay(100))
      expect(await booksOf(2)).toHaveLength(1)
      expect(localStorage.getItem(POSITIONS)).toContain('"page":5')
    })
  })
})

describe('account switched outside this tab', () => {
  const user = (name: string) => example('getMe', 200, name)
  /** Server dengan satu cookie, dipakai bersama semua tab. */
  function sharedCookie(initial: string) {
    const state = { user: initial, writes: [] as string[], slow: 0 }
    server.use(
      http.get('*/api/auth/me', async () => {
        await delay(state.slow)
        return state.user ? HttpResponse.json(user(state.user)) : UNAUTHORIZED()
      }),
      http.patch('*/api/auth/me', async ({ request }) => {
        state.writes.push(state.user)
        return HttpResponse.json({ ...user(state.user), ...((await request.json()) as object) })
      }),
    )
    /** Tab lain masuk (atau keluar, dengan ''). Tab yang dibekukan tidak menerima siarannya. */
    function switchTo(next: string, { frozen = false } = {}) {
      state.user = next
      const id = next ? String(user(next).id) : ''
      localStorage.setItem('agam.session', id)
      if (!frozen)
        window.dispatchEvent(new StorageEvent('storage', { key: 'agam.session', newValue: id }))
    }
    return { state, switchTo }
  }
  const account = (name: string) => screen.findByRole('button', { name: `Akun ${name}` })
  const becomeVisible = () =>
    act(() => void document.dispatchEvent(new Event('visibilitychange', { bubbles: true })))

  it('does not write to the new account from a tab that slept through the switch', async () => {
    const { state, switchTo } = sharedCookie('admin')
    await renderApp('/profile')
    await account('Admin')
    switchTo('budi', { frozen: true })
    await userEvent.type(screen.getByLabelText('Nama tampilan'), ' Baru{Enter}')
    await account('Budi')
    expect(state.writes).toEqual([])
    // Isian milik admin tidak terbawa ke formulir Budi.
    expect(screen.getByLabelText<HTMLInputElement>('Nama tampilan').value).toBe('Budi')
    await userEvent.type(screen.getByLabelText('Nama tampilan'), ' Baru{Enter}')
    await account('Budi Baru')
    expect(state.writes).toEqual(['budi'])
  })

  it('checks the account again before a write when the tab becomes visible', async () => {
    const { state } = sharedCookie('admin')
    await renderApp('/profile')
    await account('Admin')
    const name = screen.getByLabelText('Nama tampilan')
    await userEvent.type(name, ' Baru')
    state.user = 'budi' // di luar aplikasi: penandanya tidak ikut berubah
    state.slow = 300
    await becomeVisible()
    await userEvent.type(name, '{Enter}')
    await account('Budi')
    expect(state.writes).toEqual([])
  })

  it('asks the server before a write when the browser blocks storage', async () => {
    const { state } = sharedCookie('admin')
    await renderApp('/profile')
    await account('Admin')
    localStorage.removeItem('agam.session')
    state.user = 'budi'
    await userEvent.type(screen.getByLabelText('Nama tampilan'), ' Baru{Enter}')
    await account('Budi')
    expect(state.writes).toEqual([])
  })

  it('drops everything cached for the previous user', async () => {
    const { switchTo } = sharedCookie('admin')
    await renderApp('/admin/users')
    await heading('Pengguna')
    await act(async () => switchTo('budi'))
    await account('Budi')
    expect(await screen.findByRole('heading', { name: 'Khusus admin' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Unggah buku' })).toBeNull()
  })

  it('ignores a slow answer for the previous user after someone else logs in', async () => {
    const { state } = sharedCookie('admin')
    let answer!: () => void
    const held = new Promise<void>((resolve) => (answer = resolve))
    server.use(
      http.patch('*/api/auth/me', async () => {
        await held
        return HttpResponse.json({ ...user('admin'), display_name: 'Admin Baru' })
      }),
      http.post('*/api/auth/logout', () => {
        state.user = ''
        return new HttpResponse(null, { status: 204 })
      }),
      http.post('*/api/auth/login', () => {
        state.user = 'budi'
        return HttpResponse.json(example('login', 200, 'budi'))
      }),
    )
    await renderApp('/profile')
    const menu = await account('Admin')
    await userEvent.type(screen.getByLabelText('Nama tampilan'), ' Baru{Enter}')
    await userEvent.click(menu)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    await heading('Masuk')
    await logIn()
    await account('Budi')
    await act(async () => {
      answer()
      await delay(200)
    })
    expect(await account('Budi')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Unggah buku' })).toBeNull()
  })

  it('leaves the page when another tab logs out', async () => {
    const { switchTo } = sharedCookie('budi')
    await renderApp('/shelves')
    await account('Budi')
    await act(async () => switchTo(''))
    await heading('Masuk')
    expect(here()).toBe('/login?next=%2Fshelves')
  })

  it('leaves the page when a sleeping tab becomes visible after a logout elsewhere', async () => {
    const { switchTo } = sharedCookie('budi')
    await renderApp('/shelves')
    await account('Budi')
    switchTo('', { frozen: true })
    await becomeVisible()
    await heading('Masuk')
  })

  it('says so when "Keluar" is refused because the account changed', async () => {
    const { switchTo } = sharedCookie('admin')
    const logout = vi.fn(() => new HttpResponse(null, { status: 204 }))
    server.use(http.post('*/api/auth/logout', logout))
    await renderApp('/shelves')
    const menu = await account('Admin')
    switchTo('budi', { frozen: true })
    await userEvent.click(menu)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    const message = /^Belum keluar\. Akun di browser ini sudah berganti/
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0)
    await account('Budi')
    expect(logout).not.toHaveBeenCalled()
  })

  it('tells other tabs about its own login and logout', async () => {
    await renderApp('/shelves')
    await userEvent.click(await account('Budi'))
    expect(localStorage.getItem('agam.session')).toBe('2')
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    await heading('Masuk')
    expect(localStorage.getItem('agam.session')).toBe('')
    await logIn()
    await heading('Katalog')
    expect(localStorage.getItem('agam.session')).toBe('2')
  })
})
