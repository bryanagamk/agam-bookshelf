import { useMutation, useQuery } from '@tanstack/react-query'
import { CircleCheck, TriangleAlert } from 'lucide-react'
import { ApiError, errorMessage } from '@/api/errors'
import { BookCover } from '@/components/BookCover'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { toast } from '@/components/toast'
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
import { Skeleton } from '@/components/ui/skeleton'
import { bookQuery } from '@/features/book/queries'
import { isIosStandalone } from '@/pwa/standalone'
import { countsText, countTotal } from './counts'
import { fileSize } from './format'
import { exportAnnotations, IMPORT_MAX_BYTES, type ExportFile } from './queries'

/** Browser butuh waktu untuk mulai membaca berkasnya. */
const KEEP_MS = 60_000

function save({ name, content }: ExportFile) {
  const url = URL.createObjectURL(content)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), KEEP_MS)
}

/**
 * Lembar bagikan iPhone, dengan pilihan "Simpan ke File". Hanya boleh dibuka langsung dari ketukan,
 * jadi berkasnya sudah harus siap.
 */
async function share({ name, content }: ExportFile) {
  // iOS tidak mengenal text/markdown.
  const files = [new File([content], name, { type: 'text/plain' })]
  try {
    await navigator.share({ files })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return // ditutup pengguna
    toast.error('Berkas belum tersimpan. Coba lagi, atau buka aplikasi ini di Safari.')
  }
}

export default function ExportDialog(props: {
  open: boolean
  onClose: () => void
  bookId: number
}) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export anotasi</DialogTitle>
          <DialogDescription>
            Bookmark, highlight, dan catatan Anda dari satu buku, dalam satu berkas Markdown.
          </DialogDescription>
        </DialogHeader>
        <ExportBook id={props.bookId} onClose={props.onClose} />
      </DialogContent>
    </Dialog>
  )
}

function ExportBook({
  id,
  onClose,
}: {
  id: number
  onClose: () => void
}) {
  // Jumlahnya berubah setiap kali membaca.
  const { data: book, error, isFetching, refetch } = useQuery({
    ...bookQuery(id),
    refetchOnMount: 'always',
  })
  const download = useMutation({
    networkMode: 'always',
    mutationFn: () => exportAnnotations(id),
    onSuccess: (exported) => {
      if (!viaShareSheet) save(exported)
    },
  })
  const viaShareSheet = isIosStandalone()
  const file = download.data
  const isGone = [error, download.error].some((e) => e instanceof ApiError && e.status === 404)
  if (isGone) {
    return (
      <>
        <DialogBody>
          <p role="alert" className="text-sm">
            Buku ini tidak lagi tersedia, begitu juga anotasinya.
          </p>
        </DialogBody>
        <DialogFooter>
          <Button className="rounded-full" onClick={onClose}>
            Selesai
          </Button>
        </DialogFooter>
      </>
    )
  }
  const nothing = book && !isFetching && countTotal(book.my_annotation_counts) === 0
  return (
    <>
      <DialogBody>
        {book ? (
          <div className="flex items-center gap-4">
            <BookCover book={book} className="w-14 shrink-0" />
            <div className="min-w-0">
              <p className="line-clamp-3 font-semibold break-words">{book.title}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {countsText(book.my_annotation_counts) || 'Belum ada anotasi di buku ini.'}
              </p>
            </div>
          </div>
        ) : error ? (
          <div className="flex flex-wrap items-center gap-x-3 text-sm">
            <p role="alert" className="text-destructive">
              {errorMessage(error)}
            </p>
            <Button
              variant="link"
              className="px-0 dense:px-0"
              loading={isFetching}
              onClick={() => void refetch()}
            >
              Coba lagi
            </Button>
          </div>
        ) : (
          <SkeletonGroup label="Memuat buku…" className="flex items-center gap-4">
            <Skeleton className="h-21 w-14" />
            <Skeleton className="h-5 w-40" />
          </SkeletonGroup>
        )}
        <div role="status" className="empty:hidden">
          {file && (
            <p className="flex gap-2.5 text-sm">
              <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" />
              <span className="min-w-0 wrap-anywhere">
                {file.name} ({fileSize(file.content.size)}){' '}
                {viaShareSheet ? 'siap disimpan.' : 'diunduh.'}
              </span>
            </p>
          )}
        </div>
        {file && file.content.size > IMPORT_MAX_BYTES && (
          <p role="alert" className="flex gap-2.5 rounded-xl bg-secondary p-3.5 text-sm">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            Berkas ini lebih besar dari {fileSize(IMPORT_MAX_BYTES)}, batas untuk import. Isinya
            lengkap dan bisa dibaca, tetapi tidak bisa diimpor kembali.
          </p>
        )}
        {download.error && (
          <p role="alert" className="text-sm text-destructive">
            Berkas belum terunduh. {errorMessage(download.error)}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        {file ? (
          <>
            <Button
              variant={viaShareSheet ? 'secondary' : 'default'}
              className="rounded-full"
              onClick={onClose}
            >
              Selesai
            </Button>
            {viaShareSheet && (
              <Button className="rounded-full" onClick={() => void share(file)}>
                Simpan berkas
              </Button>
            )}
          </>
        ) : (
          <Button
            className="rounded-full"
            disabled={!book || nothing}
            loading={download.isPending}
            onClick={() => download.mutate()}
          >
            Unduh .md
          </Button>
        )}
      </DialogFooter>
    </>
  )
}
