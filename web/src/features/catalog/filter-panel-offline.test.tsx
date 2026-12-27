import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { guardLogout } from '@/lib/logout-guard'
import { server } from '@/mocks/node'
import { readParams } from './catalog-params'
import FilterPanel from './FilterPanel'
import { FilterPanelFailure } from './FilterPanelFallback'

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

it('asks before it loads the page again while something is not finished', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const release = guardLogout(() => Promise.resolve(true))
  render(<FilterPanelFailure />)
  await userEvent.click(screen.getByRole('button', { name: 'Muat ulang halaman' }))
  expect(confirm).toHaveBeenCalledOnce()
  release()
  confirm.mockRestore()
})
