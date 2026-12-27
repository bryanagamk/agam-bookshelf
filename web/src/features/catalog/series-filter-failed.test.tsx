import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { server } from '@/mocks/node'
import { Component as CatalogPage } from './CatalogPage'

vi.mock('./SeriesFilter', () => Promise.reject(new Error('chunk')))
vi.mock('./FilterPanel', () => Promise.reject(new Error('chunk')))

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  vi.unstubAllGlobals()
  server.resetHandlers()
})
afterAll(() => server.close())

it.each([
  ['row', false],
  ['panel', true],
])('lets go of the series when the code of the %s cannot be loaded', async (_, wide) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: wide && query === '(width >= 80rem)',
    addEventListener() {},
    removeEventListener() {},
  }))
  server.use(
    http.get('*/api/books', () => HttpResponse.json({ items: [], next_cursor: null })),
    http.get('*/api/books/continue-reading', () => HttpResponse.json({ items: [] })),
  )
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id: 2, role: 'reader' } as User)
  const router = createMemoryRouter([{ path: '/', element: <CatalogPage /> }], {
    initialEntries: ['/?series=S&tag=novel'],
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(screen.getAllByText('Filter gagal dimuat.')).not.toHaveLength(0))
  await userEvent.click(await screen.findByRole('button', { name: /^Hapus filter\s*Seri: S$/ }))
  expect(router.state.location.search).toBe('?tag=novel')
})
