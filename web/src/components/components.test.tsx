import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/errors'
import { Button } from './Button'
import { ConfirmDialog } from './ConfirmDialog'
import { Input } from './Input'
import { Modal } from './Modal'
import { toast, toastStore } from './toast'
import { Toaster } from './Toaster'

const focused = () => document.activeElement

/** Seperti di browser: aplikasi di dalam #root, dialog di portal pada <body>. */
function renderInRoot(ui: React.ReactElement) {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.append(root)
  return render(ui, { container: root })
}

afterEach(() => {
  document.getElementById('root')?.remove()
  toastStore.get().forEach((item) => toast.dismiss(item.id))
  vi.useRealTimers()
})

describe('Button', () => {
  it('does not submit forms by default and ignores clicks while loading', async () => {
    const onSubmit = vi.fn((event: React.SubmitEvent) => event.preventDefault())
    const onClick = vi.fn()
    render(
      <form onSubmit={onSubmit}>
        <Button onClick={onClick}>Biasa</Button>
        <Button type="submit" loading onClick={onClick}>
          Kirim
        </Button>
      </form>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Biasa' }))
    await userEvent.click(screen.getByRole('button', { name: 'Kirim' }))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('Input', () => {
  it('connects label, hint and error', () => {
    render(<Input label="Judul" hint="Maksimal 200" error="Wajib diisi" />)
    const input = screen.getByLabelText('Judul')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const described = input.getAttribute('aria-describedby')!.split(' ')
    expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Maksimal 200',
      'Wajib diisi',
    ])
  })

  it('keeps an accessible name when the label is hidden', () => {
    render(<Input label="Cari buku" hideLabel type="search" />)
    expect(screen.getByRole('searchbox', { name: 'Cari buku' })).toBeTruthy()
  })
})

function ModalDemo({ dismissible, nested }: { dismissible?: boolean; nested?: boolean }) {
  const [open, setOpen] = useState(false)
  const [childOpen, setChildOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Buka</button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Ubah rak"
        description="Deskripsi"
        dismissible={dismissible}
        footer={<Button onClick={() => setChildOpen(true)}>Lanjut</Button>}
      >
        <Input label="Nama" />
      </Modal>
      {nested && <Modal open={childOpen} onClose={() => setChildOpen(false)} title="Anak" />}
    </>
  )
}

describe('Modal', () => {
  it('traps focus, closes on Escape and returns focus to the opener', async () => {
    const user = userEvent.setup()
    renderInRoot(<ModalDemo />)
    const opener = screen.getByRole('button', { name: 'Buka' })
    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: 'Ubah rak' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.getElementById('root')!.hasAttribute('inert')).toBe(true)
    expect(focused()).toBe(screen.getByLabelText('Nama'))

    await user.tab()
    expect(focused()).toBe(screen.getByRole('button', { name: 'Lanjut' }))
    await user.tab()
    expect(focused()).toBe(screen.getByRole('button', { name: 'Tutup' }))
    await user.tab({ shift: true })
    expect(focused()).toBe(screen.getByRole('button', { name: 'Lanjut' }))

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.getElementById('root')!.hasAttribute('inert')).toBe(false)
    expect(focused()).toBe(opener)
  })

  it('closes on a backdrop click but not when a drag ends on the backdrop', async () => {
    renderInRoot(<ModalDemo />)
    await userEvent.click(screen.getByRole('button', { name: 'Buka' }))
    const dialog = screen.getByRole('dialog')
    const backdrop = dialog.parentElement!
    fireEvent.pointerDown(dialog)
    fireEvent.click(backdrop)
    expect(screen.queryByRole('dialog')).not.toBeNull()
    await userEvent.click(backdrop)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores Escape and the backdrop when not dismissible', async () => {
    renderInRoot(<ModalDemo dismissible={false} />)
    await userEvent.click(screen.getByRole('button', { name: 'Buka' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })

  it('Escape closes only the top dialog of a stack', async () => {
    renderInRoot(<ModalDemo nested />)
    await userEvent.click(screen.getByRole('button', { name: 'Buka' }))
    await userEvent.click(screen.getByRole('button', { name: 'Lanjut' }))
    expect(screen.getByRole('dialog', { name: 'Anak' })).toBeTruthy()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Anak' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Ubah rak' })).toBeTruthy()
    expect(focused()).toBe(screen.getByRole('button', { name: 'Lanjut' }))
  })
})

describe('ConfirmDialog', () => {
  it('starts on Cancel, stays open with the error on failure and closes on success', async () => {
    const onClose = vi.fn()
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({ status: 409, code: 'last_admin', message: 'Admin terakhir.' }),
      )
      .mockResolvedValueOnce(undefined)
    render(
      <ConfirmDialog
        open
        onClose={onClose}
        onConfirm={onConfirm}
        title="Hapus?"
        confirmLabel="Hapus"
        destructive
      />,
    )
    expect(screen.getByRole('alertdialog', { name: 'Hapus?' })).toBeTruthy()
    expect(focused()).toBe(screen.getByRole('button', { name: 'Batal' }))

    await userEvent.click(screen.getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Admin terakhir.'))
    expect(onClose).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

describe('Toast', () => {
  it('announces through live regions that exist beforehand', () => {
    render(<Toaster />)
    const polite = screen.getByRole('status')
    const assertive = screen.getByRole('alert')
    expect(polite.getAttribute('aria-live')).toBe('polite')
    expect(assertive.getAttribute('aria-live')).toBe('assertive')
    act(() => {
      toast.success('Tersimpan')
      toast.error('Gagal')
    })
    expect(polite.textContent).toBe('Tersimpan')
    expect(assertive.textContent).toBe('Gagal')
  })

  it('disappears by itself, but not while hovered', () => {
    vi.useFakeTimers()
    render(<Toaster />)
    act(() => void toast.success('Tersimpan'))
    const card = screen.getByText('Tersimpan').parentElement!
    fireEvent.pointerEnter(card)
    act(() => void vi.advanceTimersByTime(60_000))
    expect(screen.queryByText('Tersimpan')).not.toBeNull()
    fireEvent.pointerLeave(card)
    act(() => void vi.advanceTimersByTime(5_000))
    expect(screen.queryByText('Tersimpan')).toBeNull()
  })
})
