import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { guardLogout } from './logout-guard'
import {
  confirmReload,
  mayReload,
  mayReloadOnce,
  setUnsavedWork,
  warnBeforeUnload,
} from './unsaved-work'

const confirm = vi.fn<(question?: string) => boolean>()
/** Whether the browser would show its own question. */
const browserAsks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] })
  sessionStorage.clear()
  vi.stubGlobal('confirm', confirm.mockReset())
})
afterEach(() => {
  setUnsavedWork('ulasan', false)
  window.removeEventListener('beforeunload', warnBeforeUnload)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reloads by itself once per reason, and never when that cannot be remembered', () => {
  expect(mayReloadOnce('a')).toBe(true)
  expect(mayReloadOnce('a')).toBe(false)
  expect(mayReloadOnce('b')).toBe(true)
  expect(mayReloadOnce('a')).toBe(false)
  sessionStorage.setItem('agam.reloads', '{rusak')
  expect(mayReloadOnce('c')).toBe(false)
  sessionStorage.clear()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError')
  })
  expect(mayReloadOnce('d')).toBe(false)
})

it('reloads without a question when nothing can be lost', () => {
  expect(confirmReload()).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
  expect(mayReload(new QueryClient())).toBe(true)
})

it('asks about work that is running, where the browser would not or would ask again', () => {
  // As an upload does it.
  const release = guardLogout(() => Promise.resolve(true))
  window.addEventListener('beforeunload', warnBeforeUnload)
  confirm.mockReturnValueOnce(false).mockReturnValueOnce(true)
  expect(confirmReload()).toBe(false)
  expect(browserAsks()).toBe(true)
  expect(confirmReload()).toBe(true)
  expect(browserAsks()).toBe(false)
  // Only for that one reload, also when the page stayed after all.
  vi.advanceTimersByTime(3000)
  expect(browserAsks()).toBe(true)
  expect(confirm).toHaveBeenCalledTimes(2)
  release()
})
