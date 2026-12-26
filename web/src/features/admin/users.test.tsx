import { QueryClientProvider } from '@tanstack/react-query'
import { act as reactAct, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
import { Component as LoginPage } from '@/features/auth/LoginPage'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { server } from '@/mocks/node'
import { temporaryPassword } from './temporary-password'
import { Component as UsersPage } from './UsersPage'

const person = (id: number, display_name: string, change: Partial<User> = {}): User => ({
  id,
  display_name,
  email: `${display_name.toLowerCase()}@example.com`,
  role: 'reader',
  password_change_suggested: false,
  created_at: '2026-12-02T09:15:00Z',
  ...change,
})
const failure = (status: number, code: string, details?: object) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}`, details } }, { status })

let users: User[]
let sent: unknown[]
let invitations: { id: number; label: string; expires_at: string; created_at: string }[]

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  users = [person(1, 'Agam', { role: 'admin' }), person(2, 'Budi')]
  sent = []
  invitations = []
  server.use(
    http.get('*/api/invitations', () => HttpResponse.json({ items: invitations })),
    http.post('*/api/invitations', async ({ request }) => {
      const { label } = (await request.json()) as { label: string }
      const dates = { created_at: '2026-12-22T10:00:00Z', expires_at: '2026-12-29T10:00:00Z' }
      invitations = [{ id: 5, label, ...dates }]
      return HttpResponse.json({ ...invitations[0], token: 'RAHASIA' }, { status: 201 })
    }),
    http.get('*/api/users', () => HttpResponse.json({ items: users, next_cursor: null })),
    http.get('*/api/auth/me', () => HttpResponse.json(users[0])),
    http.post('*/api/users', async ({ request }) => {
      const body = (await request.json()) as { email: string }
      sent.push(body)
      const user = person(3, 'Dewi', { email: body.email, password_change_suggested: true })
      users = [...users, user]
      return HttpResponse.json(user, { status: 201 })
    }),
    http.patch('*/api/users/:id', async ({ params, request }) => {
      const change = (await request.json()) as Partial<User>
      sent.push(change)
      users = users.map((user) => (user.id === Number(params.id) ? { ...user, ...change } : user))
      return HttpResponse.json(users.find((user) => user.id === Number(params.id)))
    }),
    http.post('*/api/users/:id/reset-password', async ({ params, request }) => {
      sent.push([params.id, await request.json()])
      return new HttpResponse(null, { status: 204 })
    }),
    http.delete('*/api/users/:id', ({ params }) => {
      sent.push(`hapus ${String(params.id)}`)
      users = users.filter((user) => user.id !== Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  )
})
afterEach(() => {
  toast.dismiss()
  vi.restoreAllMocks()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(me = users[0]) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, me)
  const router = createMemoryRouter(
    [
      { path: '/admin/users', element: <UsersPage /> },
      { path: '/admin/users/:userId', element: <h1>Satu pengguna</h1> },
      { path: '/login', element: <LoginPage /> },
      { path: '/', element: <h1>Katalog</h1> },
    ],
    { initialEntries: ['/', '/admin/users'] },
  )
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return { client, router }
}
const click = async (role: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(role, { name }))
const field = (name: string) => screen.findByRole<HTMLInputElement>('textbox', { name })
async function act(name: string, action: string) {
  await click('button', `Tindakan untuk ${name}`)
  await click('menuitem', action)
}

describe('invitations', () => {
  it('makes a link, shows it once and lists what is open', async () => {
    const user = userEvent.setup()
    open()
    await screen.findByRole('list', { name: 'Pengguna' })
    expect(screen.queryByText('Undangan yang belum dipakai')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Undang' }))
    await user.type(await field('Untuk siapa'), 'Dewi, klub buku')
    await user.click(screen.getByRole('button', { name: 'Buat link' }))
    const link = `${window.location.origin}/invite#RAHASIA`
    await screen.findByText(link)
    await user.click(screen.getByRole('button', { name: 'Salin link' }))
    await screen.findByRole('button', { name: 'Tersalin' })
    expect(await navigator.clipboard.readText()).toBe(link)
    await user.click(screen.getByRole('button', { name: 'Selesai' }))
    const list = await screen.findByRole('list', { name: 'Undangan yang belum dipakai' })
    expect(within(list).getByRole('listitem').textContent).toMatch(
      /Dewi, klub buku.*Berlaku sampai 29 Des 2026/,
    )
    expect(screen.queryByText(link)).toBeNull()
  })

  it.each([204, 404])('withdraws one (%i)', async (status) => {
    invitations = [{ id: 5, label: '', created_at: '2026-12-22', expires_at: '2026-12-29' }]
    server.use(
      http.delete('*/api/invitations/5', () => {
        invitations = []
        return status === 404 ? failure(404, 'not_found') : new HttpResponse(null, { status })
      }),
    )
    open()
    await click('button', 'Batalkan undangan Tanpa catatan')
    await click('button', 'Batalkan undangan')
    await screen.findByText('Undangan tidak berlaku lagi')
    await waitFor(() => expect(screen.queryByText('Undangan yang belum dipakai')).toBeNull())
  })
})

describe('list', () => {
  it('puts the own account and admins first, then sorts by name', async () => {
    users = [
      person(4, 'Zaki', { role: 'admin' }),
      person(5, 'Siti', { password_change_suggested: true }),
      ...users.toReversed(),
    ]
    users.sort((a, b) => b.id - a.id)
    const me = users.find(({ id }) => id === 1)!
    open(me)
    const list = await screen.findByRole('list', { name: 'Pengguna' })
    const rows = within(list).getAllByRole('listitem')
    expect(rows.map((row) => row.querySelector('p span')?.textContent)).toEqual([
      'Agam',
      'Zaki',
      'Budi',
      'Siti',
    ])
    expect(rows[0]!.textContent).toMatch(/Anda.*Admin.*agam@example\.com/)
    expect(rows[3]!.textContent).toContain('Sandi sementara')
    expect(rows[2]!.textContent).not.toMatch(/Admin|Pembaca|Sandi/)
  })

  it('opens the page of a user from the row, and the menu from its button', async () => {
    const { router } = open()
    await act('Budi', 'Ubah nama atau peran')
    await screen.findByRole('dialog')
    expect(router.state.location.pathname).toBe('/admin/users')
    await userEvent.keyboard('{Escape}')
    await click('link', 'Budi')
    expect(router.state.location.pathname).toBe('/admin/users/2')
  })

  it('loads every page', async () => {
    server.use(
      http.get('*/api/users', ({ request }) =>
        new URL(request.url).searchParams.get('cursor') === 'c2'
          ? HttpResponse.json({ items: [person(9, 'Rara')], next_cursor: null })
          : HttpResponse.json({ items: users, next_cursor: 'c2' }),
      ),
    )
    open()
    await screen.findByText('Rara')
    expect(screen.getByText('Budi')).toBeTruthy()
  })

  it('offers a retry when loading fails', async () => {
    server.use(http.get('*/api/users', () => HttpResponse.error(), { once: true }))
    open()
    await screen.findByText(/Daftar pengguna gagal dimuat/)
    await click('button', 'Coba lagi')
    await screen.findByText('Budi')
  })

  it('does not offer to delete the own account', async () => {
    open()
    await click('button', 'Tindakan untuk Agam')
    await screen.findByRole('menuitem', { name: 'Atur ulang kata sandi' })
    expect(screen.queryByRole('menuitem', { name: /Hapus/ })).toBeNull()
  })
})

describe('create', () => {
  it('sends the account and then shows its credentials once', async () => {
    userEvent.setup() // memasang clipboard tiruan
    open()
    await click('button', 'Tambah pengguna')
    await userEvent.type(await field('Email'), ' Dewi@example.com ')
    const password = (await field('Kata sandi sementara')).value
    await click('radio', /Admin/)
    await click('button', 'Buat akun')
    await screen.findByRole('heading', { name: 'Akun dibuat' })
    expect(sent).toEqual([{ email: 'Dewi@example.com', password, role: 'admin' }])
    expect(screen.getByText(password)).toBeTruthy()

    await click('button', 'Salin data masuk')
    await screen.findByRole('button', { name: 'Tersalin' })
    expect(await navigator.clipboard.readText()).toContain(`Kata sandi: ${password}`)
    await click('button', 'Selesai')
    await waitFor(() => expect(screen.queryByText(password)).toBeNull())
    // Barisnya dituju, supaya akun baru tidak perlu dicari.
    const menu = await screen.findByRole('button', { name: 'Tindakan untuk Dewi' })
    await waitFor(() => expect(document.activeElement).toBe(menu))
  })

  async function createDewi() {
    await click('button', 'Tambah pengguna')
    await userEvent.type(await field('Email'), 'dewi@example.com')
    await click('button', 'Buat akun')
    await screen.findByRole('heading', { name: 'Akun dibuat' })
  }
  const WARNING = /belum disalin atau dibagikan/

  it('does not lose an uncopied password to the back button or Escape', async () => {
    const { router } = open()
    await createDewi()
    await reactAct(() => router.navigate(-1))
    await screen.findByText(WARNING)
    expect(router.state.location.pathname).toBe('/admin/users')
    expect(screen.getByRole('heading', { name: 'Akun dibuat' })).toBeTruthy()
    await click('button', 'Tutup saja')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await reactAct(() => router.navigate(-1))
    expect(router.state.location.pathname).toBe('/')
  })

  it.each(['Escape', 'Tutup', 'Selesai'])('warns once before closing with %s', async (how) => {
    open()
    await createDewi()
    if (how === 'Escape') await userEvent.keyboard('{Escape}')
    else await click('button', how)
    await screen.findByText(WARNING)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shares where the browser can, and does not count a cancelled share', async () => {
    const share = vi.fn().mockRejectedValueOnce(new DOMException('', 'AbortError'))
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share }))
    open()
    await createDewi()
    await click('button', 'Bagikan')
    await userEvent.keyboard('{Escape}')
    await screen.findByText(WARNING)
    await click('button', 'Bagikan')
    await waitFor(() => expect(screen.queryByText(WARNING)).toBeNull())
    expect(share.mock.calls[1]![0].text).toMatch(/http.*\nEmail: dewi@example\.com\nKata sandi: /)
    vi.unstubAllGlobals()
  })

  it('explains an email that only the server refuses', async () => {
    const details = { fields: { email: 'harus berupa alamat email' } }
    server.use(http.post('*/api/users', () => failure(422, 'validation_failed', details)))
    open()
    await click('button', 'Tambah pengguna')
    await userEvent.type(await field('Email'), 'dewi@contoh')
    await click('button', 'Buat akun')
    await screen.findByText('Tulis email lengkap, mis. nama@contoh.com.')
  })

  it('keeps no password in the cache', async () => {
    const { client } = open()
    await createDewi()
    await click('button', 'Selesai')
    await click('button', 'Tutup saja')
    await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0))
  })

  it('checks the fields before sending', async () => {
    open()
    await click('button', 'Tambah pengguna')
    const password = await field('Kata sandi sementara')
    await userEvent.clear(password)
    await userEvent.type(password, 'pendek')
    await click('button', 'Buat akun')
    await screen.findByText('Isi email pengguna.')
    expect(screen.getByText('Pakai minimal 8 karakter.')).toBeTruthy()
    await waitFor(async () => expect(document.activeElement).toBe(await field('Email')))
    expect(sent).toEqual([])
  })

  it('points at the email when it is already registered', async () => {
    server.use(http.post('*/api/users', () => failure(409, 'duplicate', { field: 'email' })))
    open()
    await click('button', 'Tambah pengguna')
    await userEvent.type(await field('Email'), 'budi@example.com')
    await click('button', 'Buat akun')
    await screen.findByText('Email ini sudah punya akun.')
    await waitFor(async () => expect(document.activeElement).toBe(await field('Email')))
  })

  it('keeps what was typed when the server is busy', async () => {
    server.use(http.post('*/api/users', () => failure(503, 'server_busy')))
    open()
    await click('button', 'Tambah pengguna')
    await userEvent.type(await field('Email'), 'dewi@example.com')
    await click('button', 'Buat akun')
    await screen.findByText('Pesan server_busy')
    expect((await field('Email')).value).toBe('dewi@example.com')
  })

  it('cannot be closed while the account is being created', async () => {
    server.use(
      http.post('*/api/users', async () => {
        await delay(300)
        return HttpResponse.json(person(3, 'Dewi'), { status: 201 })
      }),
    )
    open()
    await click('button', 'Tambah pengguna')
    await userEvent.type(await field('Email'), 'dewi@example.com')
    await click('button', 'Buat akun')
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tutup' }).disabled).toBe(true),
    )
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await screen.findByRole('heading', { name: 'Akun dibuat' })
  })
})

describe('edit', () => {
  it('sends only what changed', async () => {
    open()
    await act('Budi', 'Ubah nama atau peran')
    await click('radio', /Admin/)
    await click('button', 'Simpan')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual([{ role: 'admin' }])
  })

  it('makes somebody a contributor', async () => {
    open()
    await act('Budi', 'Ubah nama atau peran')
    await click('radio', /Kontributor/)
    await click('button', 'Simpan')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual([{ role: 'contributor' }])
    expect(await screen.findByText('Kontributor')).toBeTruthy()
  })

  it('updates the own name everywhere', async () => {
    const { client } = open()
    await act('Agam', 'Ubah nama atau peran')
    const name = await field('Nama tampilan')
    await userEvent.clear(name)
    await userEvent.type(name, 'Agam K')
    await click('button', 'Simpan')
    await screen.findByText('Agam K')
    expect(client.getQueryData(currentUserQuery.queryKey)?.display_name).toBe('Agam K')
  })

  it('explains why the last admin keeps the role', async () => {
    server.use(http.patch('*/api/users/:id', () => failure(409, 'last_admin')))
    open()
    await act('Agam', 'Ubah nama atau peran')
    await click('radio', /Pembaca/)
    expect(screen.getByText(/tidak bisa lagi mengelola/)).toBeTruthy()
    await click('button', 'Simpan')
    await screen.findByText(/Anda satu-satunya admin/)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

it('resets a password and shows the new one', async () => {
  open()
  await act('Budi', 'Atur ulang kata sandi')
  const before = (await field('Kata sandi sementara')).value
  await click('button', 'Buat kata sandi lain')
  const password = (await field('Kata sandi sementara')).value
  expect(password).not.toBe(before)
  await click('button', 'Ganti kata sandi')
  await screen.findByRole('heading', { name: 'Kata sandi diganti' })
  expect(sent).toEqual([['2', { new_password: password }]])
  expect(screen.getByText(password)).toBeTruthy()
})

it('does not show a new password when the server was too busy to reset it', async () => {
  server.use(http.post('*/api/users/:id/reset-password', () => failure(503, 'server_busy')))
  open()
  await act('Budi', 'Atur ulang kata sandi')
  await click('button', 'Ganti kata sandi')
  await screen.findByText('Pesan server_busy')
  expect(screen.queryByRole('heading', { name: 'Kata sandi diganti' })).toBeNull()
})

it('leads to the login page after resetting the own password', async () => {
  const { client, router } = open()
  await act('Agam', 'Atur ulang kata sandi')
  server.use(http.get('*/api/auth/me', () => failure(401, 'unauthorized')))
  toast.success('Disimpan ke “Rahasia Agam”')
  await screen.findByText(/Rahasia Agam/)
  await userEvent.type(await screen.findByLabelText('Kata sandi baru'), 'pilihan-sendiri')
  await click('button', 'Ganti kata sandi')
  await screen.findByText('Kata sandi diganti. Masuk dengan kata sandi baru.')
  // Lebih cepat dari notifikasi yang menutup sendiri.
  await waitFor(() => expect(screen.queryByText(/Rahasia Agam/)).toBeNull(), { timeout: 2000 })
  expect(sent).toEqual([['1', { new_password: 'pilihan-sendiri' }]])
  expect(router.state.location.search).toBe('?next=%2Fadmin%2Fusers')
  expect(client.getQueryData(currentUserQuery.queryKey)).toBeUndefined()
})

describe('delete', () => {
  it('names what is lost and deletes after confirmation', async () => {
    open()
    await act('Budi', 'Hapus pengguna…')
    const dialog = await screen.findByRole('alertdialog', { name: 'Hapus Budi?' })
    expect(dialog.textContent).toMatch(/budi@example\.com.*termasuk yang publik/)
    expect(sent).toEqual([])
    await click('button', 'Hapus pengguna')
    await waitFor(() => expect(screen.queryByText('budi@example.com')).toBeNull())
    expect(sent).toEqual(['hapus 2'])
  })

  it('treats an already deleted user as deleted', async () => {
    server.use(http.delete('*/api/users/:id', () => failure(404, 'not_found')))
    open()
    await act('Budi', 'Hapus pengguna…')
    await click('button', 'Hapus pengguna')
    await screen.findByText('Pengguna dihapus')
  })

  it('keeps the dialog open with the reason when it fails', async () => {
    server.use(http.delete('*/api/users/:id', () => failure(409, 'last_admin')))
    open()
    await act('Budi', 'Hapus pengguna…')
    await click('button', 'Hapus pengguna')
    const dialog = await screen.findByRole('alertdialog')
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBeTruthy())
  })
})

it('makes passwords that are long enough and easy to read aloud', () => {
  const made = Array.from({ length: 50 }, temporaryPassword)
  expect(new Set(made).size).toBe(50)
  for (const password of made)
    expect(password).toMatch(/^([a-hjkmnp-z2-9]{4}-){2}[a-hjkmnp-z2-9]{4}$/)
})
