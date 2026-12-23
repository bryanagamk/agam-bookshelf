import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse } from 'msw'
import { MemoryRouter } from 'react-router'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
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

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  users = [person(1, 'Agam', { role: 'admin' }), person(2, 'Budi')]
  sent = []
  server.use(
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

function open() {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, users[0])
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <UsersPage />
      </MemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  )
  return client
}
const click = async (role: string, name: string | RegExp) =>
  userEvent.click(await screen.findByRole(role, { name }))
const field = (name: string) => screen.findByRole<HTMLInputElement>('textbox', { name })
async function act(name: string, action: string) {
  await click('button', `Tindakan untuk ${name}`)
  await click('menuitem', action)
}

describe('list', () => {
  it('shows role, own account, and temporary passwords', async () => {
    users.push(person(3, 'Siti', { password_change_suggested: true }))
    open()
    const row = (await screen.findByText('Siti')).closest('tr')!
    expect(within(row).getByText('Masih memakai kata sandi sementara')).toBeTruthy()
    expect(within(row).getAllByText('Pembaca').length).toBeTruthy()
    expect(screen.getByText('(Anda)').closest('tr')!.textContent).toContain('agam@example.com')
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
    await screen.findByText('Dewi')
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

  it('updates the own name everywhere', async () => {
    const client = open()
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

it('checks the session after resetting the own password', async () => {
  let checks = 0
  open()
  await act('Agam', 'Atur ulang kata sandi')
  server.use(
    http.get('*/api/auth/me', () => {
      checks += 1
      return failure(401, 'unauthorized')
    }),
  )
  await userEvent.type(await screen.findByLabelText('Kata sandi baru'), 'pilihan-sendiri')
  await click('button', 'Ganti kata sandi')
  await waitFor(() => expect(checks).toBe(1))
  expect(sent).toEqual([['1', { new_password: 'pilihan-sendiri' }]])
  expect(screen.queryByText('pilihan-sendiri')).toBeNull()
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
