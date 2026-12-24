import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { BookReviews } from './BookReviews'

// Koneksi putus, atau tab lama setelah versi baru dipasang.
vi.mock('./Reviews', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

it('leaves the rest of the page alone when its code cannot be loaded', async () => {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id: 2, role: 'reader' } as User)
  render(
    <QueryClientProvider client={client}>
      <h1>Buku</h1>
      <BookReviews bookId={1} className="" />
    </QueryClientProvider>,
  )
  expect((await screen.findByRole('alert')).textContent).toMatch(/Muat ulang halaman ini/)
  expect(screen.getByRole('heading', { name: 'Buku' })).toBeTruthy()
})
