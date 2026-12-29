import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reloadPage } from './reload'

const go = vi.fn()
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
let asked: { message: unknown; answer: () => void }[]

beforeEach(() => {
  asked = []
  const postMessage = (message: unknown, [port]: MessagePort[]) =>
    asked.push({ message, answer: () => port.postMessage('siap') })
  vi.stubGlobal('navigator', { serviceWorker: { controller: { postMessage } } })
})
afterEach(() => {
  go.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('reloads once the service worker knows that it has to ask the server', async () => {
  const done = reloadPage({ build: 'v2', go })
  await settle()
  expect(asked[0].message).toEqual({ type: 'reload', build: 'v2' })
  expect(go).not.toHaveBeenCalled()
  asked[0].answer()
  await done
  expect(go).toHaveBeenCalledOnce()
})

it('does not wait for a service worker that says nothing', async () => {
  vi.useFakeTimers()
  void reloadPage({ go })
  await vi.advanceTimersByTimeAsync(499)
  expect(go).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(go).toHaveBeenCalledOnce()
})

it('reloads at once without a service worker', async () => {
  vi.stubGlobal('navigator', {})
  await reloadPage({ go })
  expect(go).toHaveBeenCalledOnce()
})

it('says that what is on the device does not work', async () => {
  void reloadPage({ isBroken: true, go })
  await settle()
  expect(asked[0].message).toEqual({ type: 'reload', isBroken: true })
})
