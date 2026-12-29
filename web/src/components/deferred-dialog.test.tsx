import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deferDialog } from './deferred-dialog'
import { toast } from './toast'
import { Dialog, DialogContent, DialogTitle } from './ui/dialog'

interface Props {
  open: boolean
  onClose: () => void
}
const mounted = vi.fn()
function Question({ open, onClose }: Props) {
  useState(mounted)
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Isi</DialogTitle>
      </DialogContent>
    </Dialog>
  )
}

const load = vi.fn<() => Promise<{ default: typeof Question }>>()
const gone = new TypeError('Failed to fetch dynamically imported module')
const error = vi.spyOn(toast, 'error')

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.clearAllMocks()
  error.mockImplementation(() => '')
  load.mockReset()
})
afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
  vi.useRealTimers()
})

function open() {
  const Deferred = deferDialog(load)
  function Page() {
    const [isOpen, setIsOpen] = useState(false)
    return (
      <>
        <input aria-label="Isian" />
        <button aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
          Buka
        </button>
        <Deferred open={isOpen} onClose={() => setIsOpen(false)} />
      </>
    )
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  )
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}
const button = () => screen.getByRole('button', { name: 'Buka' })
const background = () => act(() => vi.advanceTimersByTimeAsync(300))

it('keeps the page when loading fails, and tries again on every press', async () => {
  load.mockRejectedValue(gone)
  const user = open()
  await user.type(screen.getByLabelText('Isian'), 'ketikan')
  await background()
  // Tidak ada yang menunggunya.
  expect(load).toHaveBeenCalledOnce()
  expect(error).not.toHaveBeenCalled()

  for (const times of [1, 2]) {
    await user.click(button())
    await waitFor(() => expect(error).toHaveBeenCalledTimes(times))
    expect(load).toHaveBeenCalledTimes(times + 1)
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button())
  }
  expect(error.mock.calls[0]![0]).toBe(
    'Bagian ini gagal dimuat. Periksa koneksi internet Anda lalu coba lagi, atau muat ulang halaman ini.',
  )
  expect(screen.getByLabelText<HTMLInputElement>('Isian').value).toBe('ketikan')

  load.mockResolvedValue({ default: Question })
  await user.click(button())
  expect(await screen.findByRole('dialog', { name: 'Isi' })).toBeTruthy()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(button())
  expect(error).toHaveBeenCalledTimes(2)
})

it('does not advise to reload without internet, because the page may not come back', async () => {
  load.mockRejectedValue(gone)
  onlineManager.setOnline(false)
  const user = open()
  await user.click(button())
  await waitFor(() =>
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'Bagian ini gagal dimuat karena tidak ada internet. Coba lagi setelah tersambung.',
    ),
  )
})

it('loads ahead of time, but puts nothing on the page before it is opened', async () => {
  load.mockResolvedValue({ default: Question })
  const user = open()
  await background()
  expect(load).toHaveBeenCalledOnce()
  expect(mounted).not.toHaveBeenCalled()
  await user.click(button())
  expect(screen.getByRole('dialog', { name: 'Isi' })).toBeTruthy()
  expect(load).toHaveBeenCalledOnce()
})

it('says nothing when it was closed before loading failed', async () => {
  let fail = () => {}
  load.mockReturnValue(new Promise((_, reject) => (fail = () => reject(gone))))
  const user = open()
  await user.click(button())
  await user.click(button())
  await act(async () => fail())
  expect(error).not.toHaveBeenCalled()
  expect(button().getAttribute('aria-expanded')).toBe('false')
})
