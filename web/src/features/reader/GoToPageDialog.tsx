import { useState } from 'react'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface GoToPageDialogProps {
  open: boolean
  page: number
  pageCount: number
  onClose: () => void
  onGoToPage: (page: number) => void
}

export function GoToPageDialog({ open, onClose, ...form }: GoToPageDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {/* High up, so the on-screen keyboard does not cover it. */}
      <DialogContent aria-describedby={undefined} className="top-[max(9rem,28%)] max-w-xs">
        <GoToPageForm onClose={onClose} {...form} />
      </DialogContent>
    </Dialog>
  )
}

function GoToPageForm({ page, pageCount, onClose, onGoToPage }: Omit<GoToPageDialogProps, 'open'>) {
  const [value, setValue] = useState('')
  const target = /^\d+$/.test(value.trim()) ? Number(value) : null
  const valid = target !== null && target >= 1 && target <= pageCount
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid) return
        onClose()
        onGoToPage(target)
      }}
    >
      <DialogHeader>
        <DialogTitle>Lompat ke halaman</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <TextField
          label={`Nomor halaman, 1 sampai ${pageCount}`}
          inputMode="numeric"
          enterKeyHint="go"
          autoComplete="off"
          placeholder={String(page)}
          value={value}
          error={
            value.trim() !== '' && !valid ? `Masukkan angka dari 1 sampai ${pageCount}.` : undefined
          }
          onChange={(event) => setValue(event.target.value)}
        />
      </DialogBody>
      <DialogFooter>
        <Button type="submit" disabled={!valid}>
          Buka halaman
        </Button>
      </DialogFooter>
    </form>
  )
}
