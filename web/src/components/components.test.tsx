import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/errors'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmDialog } from './ConfirmDialog'
import { TextField } from './TextField'
import { toast } from './toast'
import { Toaster } from './Toaster'

const focused = () => document.activeElement
const overlay = () => document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!

/** Seperti di browser: aplikasi di dalam #root, dialog di portal pada <body>. */
function renderInRoot(ui: React.ReactElement) {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.append(root)
  return render(ui, { container: root })
}

afterEach(() => {
  document.getElementById('root')?.remove()
  toast.dismiss()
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

describe('TextField', () => {
  it('connects label, hint and error', () => {
    render(<TextField label="Judul" hint="Maksimal 200" error="Wajib diisi" />)
    const input = screen.getByLabelText('Judul')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    const described = input.getAttribute('aria-describedby')!.split(' ')
    expect(described.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Maksimal 200',
      'Wajib diisi',
    ])
  })

  it('keeps an accessible name when the label is hidden', () => {
    render(<TextField label="Cari buku" hideLabel type="search" />)
    expect(screen.getByRole('searchbox', { name: 'Cari buku' })).toBeTruthy()
  })
})

function DialogDemo({ dismissible, nested }: { dismissible?: boolean; nested?: boolean }) {
  const [open, setOpen] = useState(false)
  const [childOpen, setChildOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Buka</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent dismissible={dismissible}>
          <DialogHeader>
            <DialogTitle>Ubah rak</DialogTitle>
            <DialogDescription>Deskripsi</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <TextField label="Nama" />
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setChildOpen(true)}>Lanjut</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {nested && (
        <Dialog open={childOpen} onOpenChange={setChildOpen}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Anak</DialogTitle>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}

describe('Dialog', () => {
  it('traps focus, closes on Escape and returns focus to the opener', async () => {
    const user = userEvent.setup()
    renderInRoot(<DialogDemo />)
    const opener = screen.getByRole('button', { name: 'Buka' })
    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: 'Ubah rak' })
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Deskripsi',
    )
    // Radix menyembunyikan aplikasi di belakang dialog dari pembaca layar (pengganti aria-modal).
    expect(document.getElementById('root')!.getAttribute('aria-hidden')).toBe('true')
    expect(focused()).toBe(screen.getByLabelText('Nama'))

    await user.tab()
    expect(focused()).toBe(screen.getByRole('button', { name: 'Lanjut' }))
    await user.tab()
    expect(focused()).toBe(screen.getByRole('button', { name: 'Tutup' }))
    await user.tab()
    expect(focused()).toBe(screen.getByLabelText('Nama'))
    await user.tab({ shift: true })
    expect(focused()).toBe(screen.getByRole('button', { name: 'Tutup' }))

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.getElementById('root')!.hasAttribute('aria-hidden')).toBe(false)
    await waitFor(() => expect(focused()).toBe(opener))
  })

  it('closes on a backdrop press but not when a drag ends on the backdrop', async () => {
    renderInRoot(<DialogDemo />)
    await userEvent.click(screen.getByRole('button', { name: 'Buka' }))
    fireEvent.pointerDown(screen.getByRole('dialog'))
    fireEvent.pointerUp(overlay())
    fireEvent.click(overlay())
    expect(screen.queryByRole('dialog')).not.toBeNull()
    fireEvent.pointerDown(overlay())
    fireEvent.click(overlay())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('ignores Escape, the backdrop and the close button when not dismissible', async () => {
    renderInRoot(<DialogDemo dismissible={false} />)
    await userEvent.click(screen.getByRole('button', { name: 'Buka' }))
    await userEvent.keyboard('{Escape}')
    fireEvent.pointerDown(overlay())
    fireEvent.click(overlay())
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tutup' }).disabled).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeNull()
  })

  it('Escape closes only the top dialog of a stack', async () => {
    renderInRoot(<DialogDemo nested />)
    await userEvent.click(screen.getByRole('button', { name: 'Buka' }))
    await userEvent.click(screen.getByRole('button', { name: 'Lanjut' }))
    expect(screen.getByRole('dialog', { name: 'Anak' })).toBeTruthy()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Anak' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Ubah rak' })).toBeTruthy()
    await waitFor(() => expect(focused()).toBe(screen.getByRole('button', { name: 'Lanjut' })))
  })
})

function DeleteFromMenu({ onConfirm }: { onConfirm?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <main id="main" tabIndex={-1}>
      <DropdownMenu>
        <DropdownMenuTrigger>Menu buku</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={() => setOpen(true)}>Hapus…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        onConfirm={onConfirm ?? (() => {})}
        title="Hapus?"
        confirmLabel="Hapus"
      />
    </main>
  )
}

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

  it('cannot be dismissed while the action is running', async () => {
    const onClose = vi.fn()
    let finish = () => {}
    render(
      <ConfirmDialog
        open
        onClose={onClose}
        onConfirm={() => new Promise<void>((resolve) => (finish = resolve))}
        title="Hapus?"
        confirmLabel="Hapus"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Hapus' }))
    await userEvent.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('starts in the field when the user has to type something first', () => {
    render(
      <ConfirmDialog open onClose={() => {}} onConfirm={() => {}} title="Hapus?" confirmLabel="Ya">
        <TextField label="Ketik judul buku" />
      </ConfirmDialog>,
    )
    expect(focused()).toBe(screen.getByLabelText('Ketik judul buku'))
  })

  it('returns focus to the menu button it was opened from, or to the page if that is gone', async () => {
    const user = userEvent.setup()
    render(<DeleteFromMenu />)
    const trigger = screen.getByRole('button', { name: 'Menu buku' })
    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: 'Hapus…' }))
    await user.click(await screen.findByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(focused()).toBe(trigger))

    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: 'Hapus…' }))
    trigger.remove()
    await user.click(await screen.findByRole('button', { name: 'Batal' }))
    await waitFor(() => expect(focused()).toBe(document.getElementById('main')))
  })
})

describe('Toast', () => {
  it('announces through live regions that exist beforehand', async () => {
    render(<Toaster />)
    const polite = await waitFor(() => {
      const region = document.querySelector('section[aria-live="polite"]')
      expect(region).not.toBeNull()
      return region!
    })
    const assertive = screen.getByRole('alert')
    expect(polite.getAttribute('aria-label')).toContain('Notifikasi')
    expect(assertive.getAttribute('aria-live')).toBe('assertive')
    act(() => {
      toast.success('Tersimpan')
      toast.error('Gagal')
    })
    await waitFor(() => expect(polite.textContent).toContain('Tersimpan'))
    expect(assertive.textContent).toBe('Gagal')
    // Kartu errornya tidak dibacakan untuk kedua kali.
    const card = [...polite.querySelectorAll('[aria-live="off"]')]
    expect(card.map((element) => element.textContent)).toEqual(['Gagal'])
  })

  it('replaces the one with the same id, and closes only that one', async () => {
    render(<Toaster />)
    act(() => {
      toast.error('Lain')
      toast.error('Pertama', 'sama')
      toast.error('Kedua', 'sama')
    })
    const cards = () =>
      [...document.querySelectorAll('[data-sonner-toast]')].map((card) => card.textContent)
    await waitFor(() => expect(cards().sort()).toEqual(['Kedua', 'Lain']))
    act(() => toast.dismiss('sama'))
    await waitFor(() => expect(cards()).toEqual(['Lain']))
  })

  it('disappears by itself, but not while hovered', async () => {
    render(<Toaster />)
    await waitFor(() => expect(document.querySelector('section[aria-live]')).not.toBeNull())
    vi.useFakeTimers()
    await act(async () => {
      toast.success('Tersimpan')
      toast.success('Kedua')
      await vi.advanceTimersByTimeAsync(100)
    })
    const list = screen.getByText('Tersimpan').closest('ol')!
    fireEvent.mouseEnter(list)
    act(() => void vi.advanceTimersByTime(60_000))
    expect(screen.queryByText('Tersimpan')).not.toBeNull()
    fireEvent.mouseLeave(list)
    act(() => void vi.advanceTimersByTime(5_000))
    act(() => void vi.advanceTimersByTime(1_000))
    expect(screen.queryByText('Tersimpan')).toBeNull()
  })

  describe('with the keyboard', () => {
    async function show() {
      renderInRoot(
        <>
          <main id="main" tabIndex={-1}>
            <input aria-label="Judul" />
          </main>
          <Toaster />
        </>,
      )
      await waitFor(() => expect(document.querySelector('section[aria-live]')).not.toBeNull())
      vi.useFakeTimers({ shouldAdvanceTime: true })
      await act(async () => {
        toast.success('Tersimpan')
        toast.error('Gagal')
        await vi.advanceTimersByTimeAsync(100)
      })
      const field = screen.getByLabelText('Judul')
      field.focus()
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const close = within(cardOf('Tersimpan')).getByRole('button', { name: 'Tutup notifikasi' })
      return { field, user, close }
    }
    const cardOf = (text: string) => {
      const texts = [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')]
      return texts.find((card) => card.textContent.includes(text))!
    }
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

    it('stays while it has the focus, and goes away afterwards', async () => {
      const { field, close } = await show()
      act(() => close.focus())
      await wait(60_000)
      expect(focused()).toBe(close)
      expect(cardOf('Gagal').dataset.type).toBe('error')
      expect(cardOf('Gagal').dataset.expanded).toBe('true')
      act(() => field.focus())
      await wait(4_000)
      expect(cardOf('Tersimpan')).toBeTruthy()
      await wait(2_000)
      expect(cardOf('Tersimpan')).toBeUndefined()
      await wait(6_000)
      expect(cardOf('Gagal')).toBeUndefined()
    })

    it('gives the focus back when it is closed', async () => {
      const { field, user, close } = await show()
      act(() => close.focus())
      await user.keyboard('{Enter}')
      expect(focused()).toBe(field)
      await wait(1_000)
      expect(focused()).toBe(field)
      expect(cardOf('Tersimpan')).toBeUndefined()
      expect(cardOf('Gagal')).toBeTruthy()
    })

    it('gives the focus to the page when the earlier place is gone', async () => {
      const { field, user, close } = await show()
      act(() => close.focus())
      field.remove()
      await user.keyboard('{Enter}')
      await wait(1_000)
      expect(focused()?.id).toBe('main')
    })
  })
})
