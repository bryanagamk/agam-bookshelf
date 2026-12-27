import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import type { Book } from '@/features/book/book'

let arrive: () => Promise<void>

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
  download_allowed: false,
  is_private: false,
  cover_url: null,
  progress: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
}

const button = () => screen.getByRole('button', { name: /^Simpan/ })
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 200)))
describe('a press while the menu is still loading', () => {
  beforeEach(async () => {
    cleanup()
    // `lazy` dan `vi.mock` mengingat modulnya, jadi setiap test memakai salinan baru.
    vi.resetModules()
    let release = () => {}
    const chunk = new Promise<void>((resolve) => (release = resolve))
    vi.doMock('@/features/shelves/ShelfMenuContent', async (importOriginal) => {
      await chunk
      return importOriginal()
    })
    arrive = async () => {
      release()
      await settled()
    }
    const { BookItems } = await import('./BookItems')
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <BookItems books={[BOOK]} view="grid" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  })

  it('opens it on the very same button, before or after it arrives', async () => {
    const before = button()
    await arrive()
    expect(button()).toBe(before)
    await userEvent.click(before)
    await screen.findByRole('menu')
  })

  it.each(['[MouseLeft]', '[TouchA]'])('opens it if it arrives halfway through %s', async (key) => {
    // Menu yang terbuka menonaktifkan halaman di belakangnya.
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    const target = button()
    await user.pointer({ keys: key.replace(']', '>]'), target })
    await arrive()
    await user.pointer({ keys: key.replace('[', '[/'), target })
    await screen.findByRole('menu')
  })

  it.each(['click', 'Enter', ' '])('opens it if it arrives after %j', async (how) => {
    button().focus()
    await (how === 'click'
      ? userEvent.click(button())
      : userEvent.keyboard(`[${how === ' ' ? 'Space' : how}]`))
    await settled()
    expect(screen.queryByRole('menu')).toBeNull()
    await arrive()
    await screen.findByRole('menu')
  })

  it.each(['Escape', 'Batal'])('gets the focus back from its first dialog after %s', async (how) => {
    await arrive()
    await userEvent.click(button())
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rak baru…' }))
    await screen.findByRole('dialog')
    await (how === 'Batal'
      ? userEvent.click(screen.getByRole('button', { name: 'Batal' }))
      : userEvent.keyboard('{Escape}'))
    await waitFor(() => expect(document.activeElement).toBe(button()))
  })
})
