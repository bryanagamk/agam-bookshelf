import { QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { markGone } from '@/features/offline/gone'
import { server } from '@/mocks/node'
import { progressQueue, type Progress } from './queue'
import { useProgressSync } from './useProgressSync'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterAll(() => {
  localStorage.clear()
  server.close()
})

it('sends what waits for other books, but does not ask for those that are gone', async () => {
  const asked: number[] = []
  server.use(
    http.get('*/api/auth/me', () => HttpResponse.json({ id: 1 })),
    http.get('*/api/books/:id/progress', ({ params }) => {
      asked.push(Number(params.id))
      return HttpResponse.json({ error: { code: 'not_found', message: '' } }, { status: 404 })
    }),
  )
  const position = { page: 5, percentage: 50, client_updated_at: new Date().toISOString() }
  for (const id of [2, 3]) progressQueue(1).put(id, position)
  markGone(1, 2, 'Hilang')
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id: 1 } as User)
  const initial = { book_id: 1, page: 1, percentage: 0, status: 'unread', client_updated_at: null }
  const { unmount } = renderHook(
    () =>
      useProgressSync({
        ...{ userId: 1, bookId: 1, initial: initial as Progress, askedAt: Date.now() },
        onMovedElsewhere: () => {},
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )
  await vi.waitFor(() => expect(asked).toContain(3))
  expect(asked).not.toContain(2)
  unmount()
})
