import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import type { Book } from '@/features/book/book'
import { BookItems } from './BookItems'

const { chunk, arrive } = vi.hoisted(() => {
  let arrive = () => {}
  const chunk = new Promise<void>((resolve) => (arrive = resolve))
  return { chunk, arrive: () => arrive() }
})
vi.mock('@/features/shelves/ShelfMenu', async (importOriginal) => {
  const module = await importOriginal<object>()
  await chunk
  return module
})

const BOOK: Book = {
  id: 1,
  title: 'Laut Biru',
  authors: [],
  tags: [],
  series: null,
  series_index: null,
  language: 'id',
  published_year: null,
  page_count: 10,
  cover_url: null,
  progress: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
}

// Satu test saja: menunya hanya dimuat sekali per file.
it('keeps a press that is under way when the menu arrives', async () => {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <BookItems books={[BOOK]} view="grid" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const button = () => screen.getByRole('button', { name: /^Simpan/ })
  const user = userEvent.setup()
  await user.pointer({ keys: '[MouseLeft>]', target: button() })
  arrive()
  await act(() => new Promise((resolve) => setTimeout(resolve, 500)))
  await user.pointer({ keys: '[/MouseLeft]', target: button() })
  expect(await screen.findByRole('menu')).toBeTruthy()
})
