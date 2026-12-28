import { focusManager, onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { SidebarProvider } from '@/components/ui/sidebar'
import type { User } from '@/features/auth/current-user'
import type { Book } from '@/features/book/book'
import { server } from '@/mocks/node'
import { shelvesRoutes } from './routes'
import { SidebarShelves } from './SidebarShelves'

const book = (id: number, title: string, is_private = false): Book => ({
  id,
  title,
  authors: ['Ratna Wulandari'],
  tags: [],
  series: null,
  series_index: null,
  language: 'id',
  published_year: 2020,
  page_count: 200,
  download_allowed: false,
  is_private,
  cover_url: null,
  progress: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
})

let role: User['role']
let uploads: Book[]
let shelves: object[]
/** Permintaan daftar buku yang diterima server. */
let asked: URLSearchParams[]

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  role = 'contributor'
  uploads = [book(1, 'Peta Rempah'), book(2, 'Buku Harian', true)]
  shelves = []
  asked = []
  server.use(
    http.get('*/api/auth/me', () => HttpResponse.json({ id: 1, display_name: 'Agam', role })),
    http.get('*/api/shelves', () => HttpResponse.json({ items: shelves })),
    http.get('*/api/books', ({ request }) => {
      const search = new URL(request.url).searchParams
      asked.push(search)
      if (search.get('uploaded_by_me') !== 'true')
        return HttpResponse.json({ items: [book(9, 'Milik orang lain')], next_cursor: null })
      const limit = Number(search.get('limit'))
      return HttpResponse.json({ items: uploads.slice(0, limit), next_cursor: null })
    }),
    http.get('*/api/books/:id/delete-impact', () =>
      HttpResponse.json({
        annotation_count: 0,
        review_count: 0,
        affected_user_count: 0,
        shelf_count: 0,
      }),
    ),
    http.delete('*/api/books/:id', ({ params }) => {
      if (role !== 'contributor')
        return HttpResponse.json(
          { error: { code: 'forbidden', message: 'Tidak boleh.' } },
          { status: 403 },
        )
      uploads = uploads.filter(({ id }) => id !== Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  )
})
afterEach(() => {
  onlineManager.setOnline(true)
  focusManager.setFocused(undefined)
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path: string) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  const router = createMemoryRouter(
    [
      {
        element: (
          <SidebarProvider open onOpenChange={() => {}}>
            <nav aria-label="Sidebar">
              <SidebarShelves />
            </nav>
          </SidebarProvider>
        ),
        path: '/sidebar',
      },
      ...shelvesRoutes,
      { path: '/admin/upload', element: <h1>Unggah</h1> },
    ],
    { initialEntries: [path] },
  )
  render(
    <QueryClientProvider client={client}>
      <main id="main" tabIndex={-1}>
        <RouterProvider router={router} />
      </main>
      <Toaster />
    </QueryClientProvider>,
  )
  return { client, router }
}
const link = (name: RegExp) => screen.findByRole('link', { name })
const heading = (name: string) => screen.findByRole('heading', { level: 1, name })
const items = async () =>
  within(await screen.findByRole('list', { name: 'Buku' })).getAllByRole('listitem')
const click = async (roleName: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(roleName, { name }))
async function remove(title: string) {
  await click('button', `Kelola “${title}”`)
  await click('menuitem', /Hapus buku/)
  const dialog = within(await screen.findByRole('alertdialog'))
  await dialog.findByText(/Belum ada yang membaca/)
  await userEvent.click(dialog.getByRole('button', { name: 'Hapus buku' }))
}

it('comes first among the own shelves, also next to one with the same name', async () => {
  shelves = [
    {
      id: 5,
      name: 'Buku Saya',
      is_public: false,
      is_owner: true,
      owner: { id: 1, display_name: 'Agam' },
      book_count: 3,
    },
  ]
  open('/shelves')
  const own = within(await screen.findByRole('region', { name: 'Rak saya' }))
  const links = own.getAllByRole('link').map((item) => [item.getAttribute('href'), item.textContent])
  expect(links).toEqual([
    ['/shelves/mine', 'Buku SayaSemua buku yang Anda unggah'],
    ['/shelves/5', 'Buku Saya3 buku'],
  ])
})

it('replaces the hint to make a first shelf', async () => {
  open('/shelves')
  await link(/Buku Saya/)
  expect(screen.queryByText('Belum ada rak')).toBeNull()
  expect(screen.getAllByRole('button', { name: 'Rak baru' })).toHaveLength(1)
})

it.each([
  ['a contributor without uploads', 'contributor', 1],
  ['a reader', 'reader', 0],
  ['an admin', 'admin', 0],
] as const)('is not there for %s', async (_, as, requests) => {
  role = as
  if (as === 'contributor') uploads = []
  open('/shelves')
  await screen.findByText('Belum ada rak')
  expect(screen.queryByText('Buku Saya')).toBeNull()
  expect(asked).toHaveLength(requests)
})

it('does not leave the shelf out silently when that cannot be found out', async () => {
  server.use(
    http.get(
      '*/api/books',
      () => HttpResponse.json({ error: { code: 'internal', message: 'x' } }, { status: 500 }),
      { once: true },
    ),
  )
  open('/shelves')
  await screen.findByText('Rak gagal dimuat')
  await click('button', 'Coba lagi')
  await link(/Buku Saya/)
})

it('is in the sidebar until the last book is gone', async () => {
  const { client } = open('/sidebar')
  expect((await link(/Buku Saya/)).getAttribute('href')).toBe('/shelves/mine')
  uploads = []
  await act(() => client.invalidateQueries({ queryKey: ['books'] }))
  await waitFor(() => expect(screen.queryByRole('link', { name: /Buku Saya/ })).toBeNull())
})

it('has the own uploads only, marks the private ones, and offers what can be done', async () => {
  open('/shelves/mine')
  await heading('Buku Saya')
  const [first, second] = await items()
  expect(first.textContent).not.toContain('Privat')
  expect(second.textContent).toContain('Privat')
  expect(asked.every((search) => search.get('uploaded_by_me') === 'true')).toBe(true)
  // Rak otomatis: tidak ada yang bisa diubah pada raknya sendiri.
  for (const name of [/Ubah|Ganti nama/, /Hapus rak/, /Kelola rak/])
    expect(screen.queryByRole('button', { name })).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByRole('button', { name: /ke rak/ })).toBeNull()
  await click('button', 'Kelola “Buku Harian”')
  const edit = await screen.findByRole('menuitem', { name: 'Edit buku' })
  expect(edit.getAttribute('href')).toBe('/books/2/edit')
  expect(screen.queryByRole('menuitemcheckbox')).toBeNull()
})

it('stays on the shelf after deleting a book, and asks for uploads after the last one', async () => {
  const { router } = open('/shelves/mine')
  await remove('Peta Rempah')
  await waitFor(async () => expect(await items()).toHaveLength(1))
  await waitFor(() => expect(document.activeElement?.id).toBe('main'))
  await remove('Buku Harian')
  await screen.findByText('Belum ada buku unggahan')
  expect(router.state.location.pathname).toBe('/shelves/mine')
  // Hanya satu tombol: yang di judul halaman menghilang.
  await click('link', 'Unggah buku')
  await heading('Unggah')
})

it('closes for somebody who is no longer a contributor', async () => {
  const { client } = open('/shelves/mine')
  await items()
  role = 'reader'
  await remove('Peta Rempah')
  await screen.findByText('Khusus kontributor')
  expect(uploads).toHaveLength(2)
  await act(() => client.invalidateQueries())
  await click('link', 'Lihat semua rak')
  await screen.findByText('Belum ada rak')
  expect(screen.queryByText('Buku Saya')).toBeNull()
})

it('asks for the internet, and offers nothing that needs it', async () => {
  server.use(http.get('*/api/books', () => HttpResponse.error()))
  const { client } = open('/shelves/mine')
  await screen.findByText('Buku gagal dimuat')
  act(() => onlineManager.setOnline(false))
  await act(() => client.invalidateQueries({ queryKey: ['books'] }))
  await screen.findByText('Butuh internet')
  expect(screen.queryByRole('link', { name: 'Unggah buku' })).toBeNull()
})
