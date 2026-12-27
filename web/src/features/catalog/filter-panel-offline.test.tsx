import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { server } from '@/mocks/node'
import { readParams } from './catalog-params'
import FilterPanel from './FilterPanel'

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  onlineManager.setOnline(true)
  server.resetHandlers()
})
afterAll(() => server.close())

it('does not repeat in every card that there is no internet', async () => {
  onlineManager.setOnline(false)
  server.use(http.get('*/api/*', () => HttpResponse.error()))
  const { container } = render(
    <QueryClientProvider client={createQueryClient()}>
      <FilterPanel params={readParams(new URLSearchParams())} onChange={() => {}} />
    </QueryClientProvider>,
  )
  expect(container.innerHTML).not.toBe('')
  await waitFor(() => expect(container.innerHTML).toBe(''))
})
