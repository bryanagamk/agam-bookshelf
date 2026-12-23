import { afterEach, beforeEach, expect, it } from 'vitest'
import { exclusive } from './exclusive'

// jsdom has no Web Locks, so this is what browsers without HTTPS use.
beforeEach(() => localStorage.clear())
afterEach(() => localStorage.clear())

it('runs one at a time, and gives the results', async () => {
  let running = 0
  let most = 0
  const work = (result: number) => async () => {
    most = Math.max(most, ++running)
    await new Promise((resolve) => setTimeout(resolve, 20))
    running--
    return result
  }
  const results = await Promise.all([1, 2, 3].map((n) => exclusive('satu', work(n))))
  expect(results).toEqual([1, 2, 3])
  expect(most).toBe(1)
  expect(localStorage).toHaveLength(0)
})

it('passes errors on and lets the next one in', async () => {
  await expect(exclusive('dua', () => Promise.reject(new Error('gagal')))).rejects.toThrow('gagal')
  expect(await exclusive('dua', () => Promise.resolve('ok'))).toBe('ok')
})

it('does not wait for a tab that was closed', async () => {
  void exclusive('empat', () => new Promise(() => {}))
  await new Promise((resolve) => setTimeout(resolve, 80))
  expect(localStorage).toHaveLength(1)
  window.dispatchEvent(new Event('pagehide'))
  expect(await exclusive('empat', () => Promise.resolve('ok'))).toBe('ok')
})

it('does not wait for a tab that crashed long ago', async () => {
  localStorage.setItem('agam.lock.tiga', JSON.stringify({ owner: 'x', until: Date.now() - 1 }))
  expect(await exclusive('tiga', () => Promise.resolve('ok'))).toBe('ok')
})
