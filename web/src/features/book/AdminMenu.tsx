import { useQuery } from '@tanstack/react-query'
import { Pencil, Trash2 } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { errorMessage } from '@/api/errors'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { TextField } from '@/components/TextField'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { annotationsPath, bookAnnotationsPath } from '@/features/annotations-page/params'
import { useCurrentUser } from '@/features/auth/current-user'
import { catalogPath } from '@/features/catalog/catalog-path'
import { cameFromApp, fromApp, originOf } from '@/lib/came-from-app'
import { useTapMenu } from '@/lib/use-tap-menu'
import { editPath } from './book'
import { matchesTitle, titleToType } from './confirm-title'
import { useAllowDownload } from './bulk-queries'
import { deleteImpactQuery, useDeleteBook, type BookDetail } from './queries'

type ManagedBook = Pick<BookDetail, 'id' | 'title' | 'download_allowed'>

/** Tindakan atas satu buku untuk yang boleh mengelolanya (`can_edit`). */
export function AdminMenu({
  book,
  defaultOpen = false,
  onDeleted,
  children,
}: {
  book: ManagedBook
  defaultOpen?: boolean
  /** Bila menunya di sebuah daftar: tetap di sana. Tanpa ini, halaman buku itu ditinggalkan. */
  onDeleted?: () => void
  children: ReactElement
}) {
  const allow = useAllowDownload()
  const isAdmin = useCurrentUser().data?.role === 'admin'
  const { menu, trigger } = useTapMenu(defaultOpen)
  const [deleting, setDeleting] = useState(false)
  /** Dampaknya dihitung ulang setiap kali dialog dibuka; angka lama tidak ditampilkan dulu. */
  const [attempt, setAttempt] = useState(0)
  return (
    <>
      <DropdownMenu {...menu}>
        <DropdownMenuTrigger asChild {...trigger}>
          {children}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem asChild>
            <Link to={editPath(book.id)} state={fromApp}>
              <Pencil aria-hidden />
              Edit buku
            </Link>
          </DropdownMenuItem>
          {isAdmin && (
            <DropdownMenuCheckboxItem
              checked={book.download_allowed}
              disabled={allow.isPending}
              onCheckedChange={(allowed) => allow.mutate({ ids: [book.id], allowed })}
            >
              Izinkan unduhan
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setAttempt((old) => old + 1)
              setDeleting(true)
            }}
          >
            <Trash2 aria-hidden />
            Hapus buku…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteBookDialog
        book={book}
        attempt={attempt}
        open={deleting}
        onClose={() => setDeleting(false)}
        onDeleted={onDeleted}
      />
    </>
  )
}

/** Menampilkan dampaknya dulu; bila ada anotasi atau ulasan yang ikut hilang, awal judulnya harus diketik. */
function DeleteBookDialog({
  book,
  attempt,
  open,
  onClose,
  onDeleted,
}: {
  book: ManagedBook
  attempt: number
  open: boolean
  onClose: () => void
  onDeleted?: () => void
}) {
  const navigate = useNavigate()
  const { state } = useLocation()
  const deleteBook = useDeleteBook(book.id)
  const [typed, setTyped] = useState('')
  const {
    data: impact,
    error,
    isFetching,
    refetch,
  } = useQuery({
    ...deleteImpactQuery(book.id, attempt),
    enabled: open,
  })
  const mustType = impact !== undefined && impact.annotation_count + impact.review_count > 0

  return (
    <ConfirmDialog
      open={open}
      onClose={() => {
        setTyped('')
        onClose()
      }}
      title="Hapus buku ini?"
      description={
        <>
          <span className="font-medium break-words text-foreground select-text">{book.title}</span>{' '}
          beserta PDF-nya dihapus untuk semua orang dan tidak bisa dikembalikan.
        </>
      }
      confirmLabel="Hapus buku"
      destructive
      confirmDisabled={!impact || (mustType && !matchesTitle(typed, book.title))}
      onConfirm={async () => {
        await deleteBook()
        toast.success('Buku dihapus')
        if (onDeleted) return onDeleted()
        // Halaman anotasi buku ini ikut hilang.
        if (originOf(state) === bookAnnotationsPath(book.id))
          return navigate(annotationsPath, { replace: true })
        // Kembali ke katalog dengan filter dan posisi gulir yang tadi, bila datang dari sana.
        await (cameFromApp(state) ? navigate(-1) : navigate(catalogPath, { replace: true }))
      }}
    >
      {impact ? (
        <ImpactList impact={impact} />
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
      {mustType && (
        <TextField
          label={`Ketik “${titleToType(book.title)}” untuk melanjutkan`}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
      )}
    </ConfirmDialog>
  )
}

function ImpactList({
  impact,
}: {
  impact: {
    annotation_count: number
    review_count: number
    affected_user_count: number
    shelf_count: number
  }
}) {
  const lost = [
    impact.annotation_count > 0 && `${impact.annotation_count} bookmark, highlight, dan catatan`,
    impact.review_count > 0 && `${impact.review_count} ulasan`,
    impact.affected_user_count > 0 &&
      `Progres, anotasi, atau ulasan milik ${impact.affected_user_count} orang`,
    impact.shelf_count > 0 && `Tempatnya di ${impact.shelf_count} rak`,
  ].filter((item) => item !== false)
  if (lost.length === 0) {
    return <p className="text-sm">Belum ada yang membaca, menandai, atau mengulas buku ini.</p>
  }
  return (
    <div className="text-sm">
      <p>Yang ikut hilang:</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {lost.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  )
}
