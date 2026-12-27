import { ConfirmDialog } from '@/components/ConfirmDialog'
import { forgetBook } from './saver'

export function RemoveDialog({
  user,
  book,
  open,
  onClose,
}: {
  user: number
  book: { id: number; title: string } | null
  open: boolean
  onClose: () => void
}) {
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      onConfirm={() => book && forgetBook(user, book.id)}
      title="Hapus dari perangkat ini?"
      description={`“${book?.title ?? ''}” tetap ada di perpustakaan, begitu juga posisi baca dan anotasi Anda.`}
      confirmLabel="Hapus"
    />
  )
}
