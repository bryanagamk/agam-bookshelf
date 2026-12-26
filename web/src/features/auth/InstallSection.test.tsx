import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { InstallSection } from './InstallSection'

const title = () => screen.queryByRole('heading', { name: 'Pasang di layar utama' })
/** Seperti iPhone: `standalone` hanya ada di sana. */
function iphone(standalone: boolean) {
  Object.defineProperty(navigator, 'standalone', { value: standalone, configurable: true })
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true })
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'standalone')
  Reflect.deleteProperty(navigator, 'maxTouchPoints')
  vi.unstubAllGlobals()
})

it('shows the steps on an iPhone, until it is installed', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  iphone(false)
  const { unmount } = render(<InstallSection />)
  expect(title()).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(3)
  unmount()
  iphone(true)
  render(<InstallSection />)
  expect(title()).toBeNull()
})

it('offers a button only where the browser can install it', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  render(<InstallSection />)
  expect(title()).toBeNull()
  const prompt = vi.fn(() => Promise.resolve({ outcome: 'accepted' }))
  act(() => {
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), { prompt }))
  })
  await userEvent.click(screen.getByRole('button', { name: 'Pasang aplikasi' }))
  expect(prompt).toHaveBeenCalledOnce()
  expect(title()).toBeNull()
})
