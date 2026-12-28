import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { savedKey } from '@/features/offline/saved'
import { currentUserQuery, type User } from './current-user'
import { Component as ProfilePage } from './ProfilePage'

vi.mock('@/features/offline/OfflineSection', () => {
  throw new TypeError('Failed to fetch dynamically imported module')
})
afterEach(() => localStorage.clear())

async function open() {
  const client = createQueryClient()
  client.setQueryData(currentUserQuery.queryKey, { id: 1, display_name: 'Budi', email: 'b@x' } as User)
  render(
    <QueryClientProvider client={client}>
      <ProfilePage />
    </QueryClientProvider>,
  )
  await screen.findByRole('heading', { name: 'Profil' })
}

it('says that books are on the device when their part of the page cannot be loaded', async () => {
  localStorage.setItem(savedKey(1), '[7]')
  await open()
  const section = await screen.findByRole('region', { name: 'Buku offline' })
  expect(section.textContent).toContain('Buku Anda tetap tersimpan di perangkat ini.')
  expect(screen.getByRole('button', { name: 'Muat ulang' })).toBeTruthy()
})

it('does not mention them when there are none', async () => {
  await open()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(screen.queryByRole('region', { name: 'Buku offline' })).toBeNull()
})
