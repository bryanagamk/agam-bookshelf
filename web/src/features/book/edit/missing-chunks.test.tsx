import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { toast } from '@/components/toast'
import { fromApp } from '@/lib/came-from-app'
import { server } from '@/mocks/node'
import { Component as BookEditPage } from '../BookEditPage'

// Koneksi putus, atau tab lama setelah versi baru dipasang.
vi.mock('@/components/ConfirmDialog', () => {
  throw new Error('Failed to fetch dynamically imported module')
})
vi.mock('./FetchInfoDialog', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => vi.restoreAllMocks())
afterAll(() => server.close())

const title = () => screen.getByLabelText<HTMLInputElement>('Judul')
let router: ReturnType<typeof createMemoryRouter>
beforeEach(async () => {
  router = createMemoryRouter(
    [
      { path: '/books/:bookId', element: <h1>Detail</h1> },
      { path: '/books/:bookId/edit', element: <BookEditPage /> },
    ],
    { initialEntries: ['/books/1', { pathname: '/books/1/edit', state: fromApp }] },
  )
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  await userEvent.type(await screen.findByLabelText('Judul'), ' baru')
})

it('keeps the form when "Cari info buku" cannot be loaded', async () => {
  const error = vi.spyOn(toast, 'error')
  await userEvent.click(screen.getByRole('button', { name: 'Cari info buku' }))
  await waitFor(() => expect(error).toHaveBeenCalledTimes(1))
  expect(title().value).toMatch(/ baru$/)
})

it('still asks before leaving when its own dialog cannot be loaded', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await act(() => router.navigate(-1))
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  expect(router.state.location.pathname).toBe('/books/1/edit')
  expect(title().value).toMatch(/ baru$/)

  confirm.mockReturnValue(true)
  await act(() => router.navigate(-1))
  await screen.findByRole('heading', { name: 'Detail' })
  expect(confirm).toHaveBeenCalledTimes(2)
})
