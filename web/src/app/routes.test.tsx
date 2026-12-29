import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { createMemoryRouter, type RouteObject } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { api } from '@/api/client'
import { guardLogout } from '@/lib/logout-guard'
import { resetMockState } from '@/mocks/handlers'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { createQueryClient } from './query-client'
import { routes } from './routes'
import { connectSession } from './session'

/** Mengunduh dan mengompilasi modul halaman bukan bagian yang diuji, jadi jangan masuk waktu tunggu. */
async function loadPages(list: RouteObject[]) {
  for (const route of list) {
    if (route.path?.startsWith('_')) continue // pratinjau dev
    if (typeof route.lazy === 'function') await route.lazy()
    if (route.children) await loadPages(route.children)
  }
}

beforeAll(async () => {
  vi.stubGlobal('scrollTo', () => {})
  server.listen({ onUnhandledRequest: 'error' })
  await loadPages(routes)
})
afterEach(() => {
  server.resetHandlers()
  resetMockState()
  vi.restoreAllMocks()
  localStorage.clear()
})
afterAll(() => server.close())

function renderApp(path: string) {
  const queryClient = createQueryClient()
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  onTestFinished(connectSession(router, queryClient))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, queryClient }
}

const getMe = mockOperations.find((op) => op.operationId === 'getMe')!
const admin = getMe.responses[0]!.examples.admin as Record<string, unknown>

describe('routes', () => {
  it.each([
    ['/', 'Beranda'],
    ['/catalog', 'Katalog'],
    ['/books/1', 'Clean Architecture'],
    ['/shelves', 'Rak'],
    ['/shelves/1', 'Favorit'],
    ['/annotations', 'Anotasi'],
    ['/profile', 'Profil'],
    ['/login', 'Masuk'],
    ['/tidak/ada', 'Halaman tidak ditemukan'],
  ])('%s shows "%s"', async (path, heading) => {
    renderApp(path)
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeTruthy()
    await waitFor(() => expect(document.title).toBe(`${heading} · Agam Bookshelf`))
  })

  it.each([
    ['/admin', 'Kelola'],
    ['/admin/books', 'Koleksi'],
    ['/admin/users', 'Pengguna'],
  ])('%s shows "%s" to admins only', async (path, heading) => {
    renderApp(path)
    expect(await screen.findByRole('heading', { level: 1, name: 'Khusus admin' })).toBeTruthy()
    cleanup()
    server.use(http.get('*/api/auth/me', () => HttpResponse.json(admin)))
    renderApp(path)
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeTruthy()
    await waitFor(() => expect(document.title).toBe(`${heading} · Agam Bookshelf`))
  })

  it.each(['/admin/users/2', '/admin/users/2/shelves/2', '/admin/users/2/annotations/1'])(
    '%s asks for the activity of a user only as an admin',
    async (path) => {
      const asked: string[] = []
      const note = ({ request }: { request: Request }) => {
        const { pathname } = new URL(request.url)
        if (pathname.startsWith('/api/users')) asked.push(pathname)
      }
      server.events.on('request:start', note)
      onTestFinished(() => server.events.removeListener('request:start', note))
      server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...admin, role: 'contributor' })))
      renderApp(path)
      expect(await screen.findByRole('heading', { level: 1, name: 'Khusus admin' })).toBeTruthy()
      expect(asked).toEqual([])
      cleanup()
      server.use(http.get('*/api/auth/me', () => HttpResponse.json(admin)))
      renderApp(path)
      expect(await screen.findByRole('list', { name: /^(Buku|Anotasi)$/ })).toBeTruthy()
      await waitFor(() => expect(document.title).toBe('Aktivitas pengguna · Agam Bookshelf'))
    },
  )

  it.each([
    ['/books/1/edit', 'Edit buku'],
    ['/admin/upload', 'Unggah buku'],
  ])('%s shows "%s" to contributors, not to readers', async (path, heading) => {
    renderApp(path)
    const refusal = { level: 1, name: 'Khusus admin dan kontributor' }
    expect(await screen.findByRole('heading', refusal)).toBeTruthy()
    cleanup()
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...admin, role: 'contributor' })))
    renderApp(path)
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeTruthy()
    const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(links).toContain('/admin/upload')
    expect(links).not.toContain('/admin/users')
    expect(links).not.toContain('/admin')
  })

  it('moves focus to the main content after navigating', async () => {
    renderApp('/')
    await screen.findByRole('heading', { level: 1, name: 'Beranda' })
    await userEvent.click(screen.getAllByRole('link', { name: 'Rak' })[0]!)
    await screen.findByRole('heading', { level: 1, name: 'Rak' })
    await waitFor(() => expect(document.activeElement?.id).toBe('main'))
  })

  it('keeps the logo in the collapsed sidebar, and its button in the content', async () => {
    localStorage.setItem('agam.sidebar', 'closed')
    renderApp('/annotations/1')
    const nav = (await screen.findAllByRole('link', { name: 'Anotasi', current: 'page' }))[0]!
    const sidebar = nav.closest<HTMLElement>('[data-slot=sidebar]')!
    expect(within(sidebar).getByRole('link', { name: 'Agam Bookshelf' })).toBeTruthy()
    const main = within(document.getElementById('main')!)
    await userEvent.click(main.getByRole('button', { name: 'Lebarkan sidebar' }))
    expect(sidebar.dataset.state).toBe('expanded')
    // Juga di halaman satu buku, dengan sidebar terbuka.
    expect(within(sidebar).getByRole('link', { name: 'Anotasi', current: 'page' })).toBeTruthy()
  })

  it('hides admin links from readers', async () => {
    renderApp('/')
    await screen.findByRole('button', { name: 'Akun Budi' })
    expect(screen.queryByRole('link', { name: 'Pengguna' })).toBeNull()
  })

  it('shows admin links to admins', async () => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json(admin)))
    renderApp('/')
    const link = await screen.findByRole('link', { name: 'Pengguna' })
    expect(within(link.closest('nav')!).getByRole('link', { name: 'Unggah buku' })).toBeTruthy()
  })
})

describe('account menu', () => {
  it('reaches the profile and switches the theme with the keyboard', async () => {
    const user = userEvent.setup()
    const { router } = renderApp('/')
    const trigger = await screen.findByRole('button', { name: 'Akun Budi' })
    trigger.focus()
    await user.keyboard('{Enter}')
    const dark = await screen.findByRole('menuitemradio', { name: 'Gelap' })
    await user.click(dark)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(dark.getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('menuitemradio', { name: 'Terang' }))
    expect(document.documentElement.dataset.theme).toBe('light')

    await user.click(screen.getByRole('menuitem', { name: 'Profil' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/profile'))
  })
})

describe('logout', () => {
  it('goes to login and clears the cache', async () => {
    const user = userEvent.setup()
    const { router, queryClient } = renderApp('/shelves')
    await user.click(await screen.findByRole('button', { name: 'Akun Budi' }))
    queryClient.setQueryData(['rahasia'], 'data user lama')
    await user.click(await screen.findByRole('menuitem', { name: 'Keluar' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Masuk' })).toBeTruthy()
    expect(router.state.location.search).toBe('')
    await waitFor(() => expect(queryClient.getQueryData(['rahasia'])).toBeUndefined())
  })
})

describe('account switched in another tab', () => {
  it('removes every cached query of the previous user', async () => {
    const { queryClient } = renderApp('/shelves')
    await screen.findByRole('button', { name: 'Akun Budi' })
    queryClient.setQueryData(['rahasia'], 'data Budi')
    server.use(http.get('*/api/auth/me', () => HttpResponse.json(admin)))
    await act(() => queryClient.invalidateQueries({ queryKey: ['auth', 'me'] }))
    expect(await screen.findByRole('button', { name: 'Akun Admin' })).toBeTruthy()
    expect(queryClient.getQueryData(['rahasia'])).toBeUndefined()
  })
})

describe('expired session', () => {
  it('redirects once to login, remembers the page and clears the cache', async () => {
    await api.POST('/api/auth/logout')
    const { router, queryClient } = renderApp('/books/1?tab=info')
    queryClient.setQueryData(['rahasia'], 'data user lama')
    expect(await screen.findByRole('heading', { level: 1, name: 'Masuk' })).toBeTruthy()
    expect(router.state.location.pathname + router.state.location.search).toBe(
      `/login?next=${encodeURIComponent('/books/1?tab=info')}`,
    )
    await waitFor(() => expect(queryClient.getQueryData(['rahasia'])).toBeUndefined())

    await api.GET('/api/auth/me')
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/books/1?tab=info')}`)
  })

  it('stays on the page for wrong login credentials', async () => {
    const { router } = renderApp('/profile')
    await screen.findByRole('heading', { level: 1, name: 'Profil' })
    await api.POST('/api/auth/login', {
      body: { email: 'budi@example.com', password: 'salah' },
      headers: { 'x-mock-status': '401' },
    })
    expect(router.state.location.pathname).toBe('/profile')
    expect(router.state.navigation.state).toBe('idle')
  })
})

describe('links to the catalog from when it was at `/`', () => {
  it.each([
    '?q=kopi',
    '?series=Juru+Peta&sort=title',
    '?tag=novel&tag=a%2Cb',
    '?min_rating=4',
    '?author=A+%26+B&language=id&publisher=Media%2C+Inc.',
  ])('%s opens the same there, and the way back still works', async (search) => {
    const { router } = renderApp('/shelves')
    await screen.findByRole('heading', { level: 1, name: 'Rak' })
    await act(() => router.navigate(`/${search}`))
    await screen.findByRole('heading', { level: 1, name: 'Katalog' })
    expect(router.state.location).toMatchObject({ pathname: '/catalog', search })
    await act(() => router.navigate(-1))
    await screen.findByRole('heading', { level: 1, name: 'Rak' })
  })

  it('leaves other addresses alone', async () => {
    const { router } = renderApp('/?utm_source=surat')
    await screen.findByRole('heading', { level: 1, name: 'Beranda' })
    expect(router.state.location.pathname).toBe('/')
  })
})

it.each(['/', '/achievements', '/achievements/'])('has "Beranda" as the current item at %s', async (path) => {
  renderApp(path)
  await waitFor(() => {
    const menus = screen.getAllByRole('navigation', { name: 'Navigasi utama' })
    for (const menu of menus)
      expect(
        within(menu)
          .getAllByRole('link')
          .filter((link) => link.getAttribute('aria-current') === 'page')
          .map((link) => link.textContent),
      ).toEqual(['Beranda'])
  })
})

describe('the menu at the bottom of a phone', () => {
  const MAX = 5
  const labels = () =>
    within(screen.getAllByRole('navigation', { name: 'Navigasi utama' }).at(-1)!)
      .getAllByRole('link')
      .map((link) => link.textContent)

  it.each([
    ['reader', ['Beranda', 'Katalog', 'Rak', 'Anotasi']],
    ['contributor', ['Beranda', 'Katalog', 'Rak', 'Anotasi', 'Unggah']],
    ['admin', ['Beranda', 'Katalog', 'Rak', 'Anotasi', 'Unggah']],
  ])('has at most five items, without the profile: %s', async (role, expected) => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...admin, role })))
    renderApp('/')
    await screen.findByRole('heading', { level: 1, name: 'Beranda' })
    expect(labels().length).toBeLessThanOrEqual(MAX)
    expect(labels()).toEqual(expected)
  })

  it.each([
    ['reader', false],
    ['contributor', false],
    ['admin', true],
  ])('leaves the rest to the menu of the account: %s', async (role, manages) => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({ ...admin, role })))
    renderApp('/')
    await userEvent.click(await screen.findByRole('button', { name: 'Akun dan tema' }))
    const menu = within(await screen.findByRole('menu'))
    expect(menu.getByRole('menuitem', { name: 'Profil' }).getAttribute('href')).toBe('/profile')
    expect(menu.getByRole('menuitem', { name: 'Keluar' })).toBeTruthy()
    const manage = menu.queryByRole('menuitem', { name: 'Kelola' })
    expect(manage?.getAttribute('href')).toBe(manages ? '/admin' : undefined)
  })
})

describe('a page that fails', () => {
  /** Kerangka yang sebenarnya, dengan halaman pengganti. */
  function openBroken(page: RouteObject, path = '/shelves') {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const replace = (list: RouteObject[]): RouteObject[] =>
      list.map((route) => {
        if (route.path === 'shelves') return { path: 'shelves', ...page } as RouteObject
        return route.children
          ? ({ ...route, children: replace(route.children) } as RouteObject)
          : route
      })
    const router = createMemoryRouter(replace(routes), { initialEntries: [path] })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    return router
  }
  const failed = () => screen.findByRole('heading', { level: 1, name: 'Halaman gagal dimuat' })

  it('keeps the navigation, and says to reload when its code is gone', async () => {
    openBroken(
      {
        lazy: () =>
          Promise.reject(new TypeError('Failed to fetch dynamically imported module: /x.js')),
      },
      '/',
    )
    await screen.findByRole('heading', { level: 1, name: 'Beranda' })
    await userEvent.click(screen.getAllByRole('link', { name: 'Rak' })[0]!)
    await failed()
    expect(screen.getByText(/Muat ulang halaman ini\./)).toBeTruthy()
    expect(document.querySelectorAll('#main')).toHaveLength(1)
    await waitFor(() => expect(document.activeElement?.id).toBe('main'))
    await userEvent.click(screen.getAllByRole('link', { name: 'Anotasi' })[0]!)
    await screen.findByRole('heading', { level: 1, name: 'Anotasi' })
  })

  it('asks before it is loaded again while something is not finished', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    onTestFinished(guardLogout(() => Promise.resolve(true)))
    openBroken({ lazy: () => Promise.reject(new TypeError('Importing a module script failed.')) })
    await failed()
    await userEvent.click(screen.getByRole('button', { name: 'Muat ulang' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(confirm.mock.calls[0]![0]).toMatch(/belum selesai.*Tetap muat ulang\?/s)
    await userEvent.click(screen.getByRole('link', { name: 'Ke katalog' }))
    expect(confirm).toHaveBeenCalledTimes(2)
    await failed()
  })

  it('has what is on the device replaced by the button, because that may be damaged', async () => {
    const postMessage = vi.fn()
    vi.stubGlobal('navigator', Object.create(navigator, {
      serviceWorker: { value: { controller: { postMessage } } },
    }))
    onTestFinished(() => void vi.unstubAllGlobals())
    openBroken({ lazy: () => Promise.reject(new SyntaxError('Unexpected end of input')) })
    await failed()
    await userEvent.click(screen.getByRole('button', { name: 'Muat ulang' }))
    expect(postMessage.mock.calls[0]![0]).toEqual({ type: 'reload', isBroken: true })
  })

  it('does not lose the focus with the button that broke it', async () => {
    function Page() {
      const [isBroken, setBroken] = useState(false)
      if (isBroken) throw new Error('rusak')
      return <button onClick={() => setBroken(true)}>Rusakkan</button>
    }
    openBroken({ Component: Page })
    await userEvent.click(await screen.findByRole('button', { name: 'Rusakkan' }))
    await failed()
    expect(document.activeElement?.id).toBe('main')
    expect(screen.getByRole('button', { name: 'Akun Budi' })).toBeTruthy()
  })
})
