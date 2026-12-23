import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { put } from './put'

class FakeXhr {
  static last: FakeXhr
  upload: { onprogress?: (event: { loaded: number }) => void } = {}
  onload?: () => void
  onerror?: () => void
  status = 200
  open = vi.fn()
  send = vi.fn()
  abort = vi.fn()
  setRequestHeader = vi.fn()
  constructor() {
    FakeXhr.last = this
  }
}
const target = {
  url: 'https://storage.test/a.pdf',
  method: 'PUT' as const,
  headers: { 'Content-Type': 'application/pdf' },
  expires_at: '',
}
const abort = new AbortController()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('sends exactly the given headers and reports progress of the body only', async () => {
  const progress = vi.fn()
  const sent = put(target, new Blob(['12345']), abort.signal, progress)
  const xhr = FakeXhr.last
  expect(xhr.open).toHaveBeenCalledWith('PUT', target.url)
  expect(xhr.setRequestHeader.mock.calls).toEqual([['Content-Type', 'application/pdf']])
  xhr.upload.onprogress!({ loaded: 3 })
  xhr.upload.onprogress!({ loaded: 9 })
  expect(progress.mock.calls).toEqual([[3], [5]])
  xhr.onload!()
  await expect(sent).resolves.toBeUndefined()
})

it('fails on an error status', async () => {
  const sent = put(target, new Blob(['1']), abort.signal)
  FakeXhr.last.status = 403
  FakeXhr.last.onload!()
  await expect(sent).rejects.toMatchObject({ temporary: true, disconnected: false, message: /403/ })
})

it('tells a lost connection apart', async () => {
  const sent = put(target, new Blob(['1']), abort.signal)
  FakeXhr.last.onerror!()
  await expect(sent).rejects.toMatchObject({ temporary: true, disconnected: true })
})

it('gives up on a silent connection, but not on a slow one', async () => {
  const sent = put(target, new Blob(['12345']), abort.signal)
  const failed = expect(sent).rejects.toMatchObject({ temporary: true })
  const xhr = FakeXhr.last
  for (let i = 0; i < 5; i += 1) {
    await vi.advanceTimersByTimeAsync(50_000)
    xhr.upload.onprogress!({ loaded: i })
  }
  expect(xhr.abort).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(70_000)
  await failed
  expect(xhr.abort).toHaveBeenCalled()
})

it('stops sending when cancelled', async () => {
  const cancel = new AbortController()
  const sent = put(target, new Blob(['1']), cancel.signal)
  cancel.abort()
  await expect(sent).rejects.toMatchObject({ name: 'AbortError' })
  expect(FakeXhr.last.abort).toHaveBeenCalled()
})
