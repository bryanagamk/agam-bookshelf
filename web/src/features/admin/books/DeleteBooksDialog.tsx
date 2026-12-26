import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { errorMessage } from '@/api/errors'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { booksDeleteImpactQuery, useDeleteBooks } from '@/features/book/bulk-queries'
import type { Book } from './queries'

const NAMED = 3

/** Dampaknya ditampilkan dulu, dan jumlah bukunya harus diketik: tidak ada jalan kembali. */
export default function DeleteBooksDialog({
  books,
  attempt,
  open,
  onClose,
  onDeleted,
}: {
  books: Book[]
  attempt: number
  open: boolean
  onClose: () => void
  onDeleted: () => void
}) {
  const [typed, setTyped] = useState('')
  const deleteBooks = useDeleteBooks()
  const ids = books.map(({ id }) => id)
  const {
    data: impact,
    error,
    isFetching,
    refetch,
  } = useQuery({ ...booksDeleteImpactQuery(ids, attempt), enabled: open })
  const phrase = `hapus ${books.length}`

  return (
    <ConfirmDialog
      open={open}
      onClose={() => {
        setTyped('')
        onClose()
      }}
      title={`Hapus ${books.length} buku?`}
      description="Buku beserta PDF-nya dihapus untuk semua orang dan tidak bisa dikembalikan."
      confirmLabel={`Hapus ${books.length} buku`}
      destructive
      confirmDisabled={!impact || typed.trim().replace(/\s+/g, ' ').toLowerCase() !== phrase}
      onConfirm={async () => {
        await deleteBooks(ids)
        toast.success(`${books.length} buku dihapus`)
        onDeleted()
      }}
    >
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {books.slice(0, NAMED).map((book) => (
          <li key={book.id} className="break-words">
            {book.title}
          </li>
        ))}
        {books.length > NAMED && <li>dan {books.length - NAMED} buku lainnya</li>}
      </ul>
      {impact ? (
        <p className="text-sm">
          {impact.affected_user_count === 0 && impact.shelf_count === 0
            ? 'Belum ada yang membaca, menandai, mengulas, atau menyimpannya di rak.'
            : `Ikut hilang: ${impact.annotation_count} bookmark, highlight, dan catatan; ${impact.review_count} ulasan; progres, anotasi, atau ulasan milik ${impact.affected_user_count} orang; tempatnya di ${impact.shelf_count} rak.`}
        </p>
      ) : error ? (
        <div className="text-sm">
          <p role="alert">Dampak penghapusan gagal dimuat. {errorMessage(error)}</p>
          <Button
            variant="secondary"
            className="mt-3 rounded-full"
            loading={isFetching}
            onClick={() => void refetch()}
          >
            Coba lagi
          </Button>
        </div>
      ) : (
        <div role="status">
          <span className="sr-only">Memeriksa dampak penghapusan…</span>
          <Skeleton className="h-4 w-3/4" />
        </div>
      )}
      <TextField
        label={`Ketik “${phrase}” untuk melanjutkan`}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
    </ConfirmDialog>
  )
}
