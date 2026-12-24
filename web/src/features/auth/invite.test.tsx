import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { connectSession } from '@/app/session'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
import { server } from '@/mocks/node'
import { currentUserQuery } from './current-user'
import { Component as InvitePage } from './InvitePage'

const DEWI = {
  id: 4,
  email: 'dewi@example.com',
  display_name: 'Dewi',
  role: 'reader',
  password_change_suggested: false,
  created_at: '2026-12-22T10:00:00Z',
}
const failure = (status: number, code: string, details?: object) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}`, details } }, { status })

let sent: unknown[]
let disconnect = () => {}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  sent = []
  server.use(
    http.get('*/api/auth/me', () => failure(401, 'unauthorized')),
    http.post('*/api/invitations/check', async ({ request }) => {
      const { token } = (await request.json()) as { token: string }
      return token === 'BAGUS'
        ? HttpResponse.json({ expires_at: '2026-12-29T10:00:00Z' })
        : failure(404, 'not_found')
    }),
    http.post('*/api/invitations/accept', async ({ request }) => {
      sent.push(await request.json())
      return HttpResponse.json({ user: DEWI }, { status: 201 })
    }),
  )
})
afterEach(() => {
  disconnect()
  toast.dismiss()
  localStorage.clear()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(path: string) {
  const client = createQueryClient()
  const router = createMemoryRouter(
    [
      { path: '/invite', element: <InvitePage /> },
      { path: '/login', element: <h1>Masuk</h1> },
      { path: '/', element: <h1>Katalog</h1> },
    ],
    { initialEntries: [path] },
  )
  disconnect = connectSession(router, client)
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return { client, router }
}
const submit = () => userEvent.click(screen.getByRole('button', { name: 'Buat akun' }))
async function fill(email = 'dewi@example.com') {
  await userEvent.type(await screen.findByLabelText('Email'), email)
  await userEvent.type(screen.getByLabelText('Nama'), ' Dewi ')
  await userEvent.type(screen.getByLabelText('Kata sandi'), 'pilihan-dewi-1')
}

it('creates the account and opens the catalog, signed in', async () => {
  const { client, router } = open('/invite#BAGUS')
  await fill()
  await submit()
  await screen.findByRole('heading', { name: 'Katalog' })
  expect(sent).toEqual([
    {
      token: 'BAGUS',
      email: 'dewi@example.com',
      display_name: 'Dewi',
      password: 'pilihan-dewi-1',
    },
  ])
  expect(client.getQueryData(currentUserQuery.queryKey)?.id).toBe(4)
  expect(router.state.location.hash).toBe('')
})

it('explains what is missing before anything is sent', async () => {
  open('/invite#BAGUS')
  await screen.findByLabelText('Email')
  await submit()
  screen.getByText('Isi email Anda.')
  screen.getByText('Isi nama Anda.')
  screen.getByText('Pakai minimal 8 karakter.')
  expect(document.activeElement).toBe(screen.getByLabelText('Email'))
  expect(sent).toEqual([])
})

it('points at the email when it already has an account', async () => {
  server.use(
    http.post('*/api/invitations/accept', () => failure(409, 'duplicate', { field: 'email' })),
  )
  open('/invite#BAGUS')
  await fill()
  await submit()
  await screen.findByText('Email ini sudah punya akun.')
  expect(document.activeElement).toBe(screen.getByLabelText('Email'))
})

it.each(['/invite', '/invite#SALAH'])('says that %s cannot be used', async (path) => {
  open(path)
  await screen.findByRole('heading', { name: 'Undangan tidak berlaku' })
  await userEvent.click(screen.getByRole('link', { name: /Masuk/ }))
  await screen.findByRole('heading', { name: 'Masuk' })
})

it('says so when the link is used up while the form is filled in', async () => {
  server.use(http.post('*/api/invitations/accept', () => failure(404, 'not_found')))
  open('/invite#BAGUS')
  await fill()
  await submit()
  await screen.findByRole('heading', { name: 'Undangan tidak berlaku' })
})

it('does not let somebody who is signed in use up the link', async () => {
  server.use(http.get('*/api/auth/me', () => HttpResponse.json(DEWI)))
  open('/invite#BAGUS')
  await screen.findByRole('heading', { name: 'Anda sudah punya akun' })
  screen.getByText(/masuk sebagai Dewi/)
  expect(screen.queryByLabelText('Email')).toBeNull()
})

it('can be tried again after a failure', async () => {
  server.use(
    http.post('*/api/invitations/check', () => failure(500, 'internal_error'), { once: true }),
  )
  open('/invite#BAGUS')
  await userEvent.click(await screen.findByRole('button', { name: 'Coba lagi' }))
  await waitFor(() => screen.getByLabelText('Email'))
})
