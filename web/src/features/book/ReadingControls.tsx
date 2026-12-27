import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Download } from 'lucide-react'
import type { MouseEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { ApiError, errorMessage, networkError, toApiError } from '@/api/errors'
import { deferMenu } from '@/components/deferred'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useCurrentUser } from '@/features/auth/current-user'
import { fromApp } from '@/lib/came-from-app'
import { isIosStandalone } from '@/pwa/standalone'
import { READING_STATUS, readerPath, shownPercent } from './book'
import { bookQuery, useSaveProgress, type BookDetail } from './queries'

const StatusMenu = deferMenu(async () => (await import('./StatusMenu')).StatusMenu, {
  className: 'w-48',
  align: 'start',
})

export function StatusControl({ book }: { book: BookDetail }) {
  const save = useSaveProgress(book.id)
  const stored = book.progress?.status ?? 'unread'
  // Pilihan langsung terlihat, dan kembali ke semula bila gagal disimpan.
  const status = (save.isPending && save.variables.status) || stored
  return (
    <div className="flex min-h-11 items-center gap-4 max-md:justify-center dense:min-h-9">
      <StatusMenu
        labels={READING_STATUS}
        status={status}
        onChange={(next) => {
          if (next !== status) save.mutate({ status: next })
        }}
      >
        <Button
          variant="secondary"
          className="rounded-full pr-3"
          aria-label={`Status baca: ${READING_STATUS[status]}`}
        >
          {status === 'finished' && <Check aria-hidden className="text-primary" />}
          {READING_STATUS[status]}
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </Button>
      </StatusMenu>
      {status === 'reading' && book.progress && (
        <span className="flex flex-1 items-center gap-3 text-sm">
          <Progress
            value={shownPercent({ ...book.progress, status })}
            aria-label="Progres baca"
            className="h-1"
          />
          <span className="font-medium tabular-nums">
            {shownPercent({ ...book.progress, status })}%
          </span>
        </span>
      )}
    </div>
  )
}

/** Tidak menulis apa pun: reader membuka halaman yang tersimpan dan memperbaruinya sendiri. */
export function ReadButton({ book }: { book: BookDetail }) {
  const { status = 'unread', page = 1 } = book.progress ?? {}
  return (
    <Button asChild size="lg" className="min-w-fit flex-1 rounded-full max-sm:px-4">
      <Link to={readerPath(book.id)} state={fromApp}>
        {status === 'finished'
          ? 'Buka buku'
          : status === 'reading' || page > 1
            ? `Lanjutkan · hlm. ${page}`
            : 'Mulai membaca'}
      </Link>
    </Button>
  )
}

/**
 * Untuk buku yang selesai atau ditandai belum dibaca, tetapi masih punya posisi. Hanya posisinya
 * yang berganti; tanda "Selesai" tetap ada sampai user sendiri mengubahnya.
 */
export function RestartButton({ book }: { book: BookDetail }) {
  const navigate = useNavigate()
  const restart = useSaveProgress(book.id)
  const { status = 'unread', page = 1 } = book.progress ?? {}
  // Server menolak halaman 1 bila jumlah halamannya tidak diketahui.
  if (status === 'reading' || page === 1 || book.page_count === 0) return null
  return (
    <Button
      variant="outline"
      className="w-full rounded-full"
      loading={restart.isPending}
      onClick={() =>
        restart.mutate(
          { page: 1, percentage: Math.round(10_000 / book.page_count) / 100 },
          { onSuccess: () => void navigate(readerPath(book.id), { state: fromApp }) },
        )
      }
    >
      Baca dari awal
    </Button>
  )
}

/**
 * Alamat di situs lain dibuka iPhone di lembar Safari, yang punya tombol selesai dan simpan. Server
 * mengarahkan berkas ke alamat seperti itu; yang diminta di sini hanya satu byte.
 */
async function openInBrowserSheet(href: string) {
  const response = await fetch(href, { headers: { Range: 'bytes=0-0' } }).catch(() => {
    throw networkError()
  })
  if (!response.ok) throw toApiError(response, null)
  window.location.assign(response.url)
}

/** Pembaca hanya melihatnya bila admin mengizinkan buku ini diunduh; admin selalu. */
export function DownloadButton({ book }: { book: BookDetail }) {
  const client = useQueryClient()
  const isAdmin = useCurrentUser().data?.role === 'admin'
  const href = `/api/books/${book.id}/file?disposition=attachment`
  // Browser mengunduh di luar aplikasi: sesi yang habis atau buku yang terhapus tidak akan terlihat.
  const download = useMutation({
    networkMode: 'always',
    mutationFn: () => client.fetchQuery({ ...bookQuery(book.id), staleTime: 0 }),
    onSuccess: (latest) => {
      if (!latest.download_allowed && !isAdmin) {
        toast.error('Admin baru saja menonaktifkan unduhan buku ini.')
        return
      }
      if (isIosStandalone()) return openInBrowserSheet(href)
      const link = document.createElement('a')
      link.href = href
      link.download = ''
      link.click()
    },
    onError: (error) => {
      if (error instanceof ApiError && [401, 404].includes(error.status)) return
      toast.error(`PDF belum terunduh. ${errorMessage(error)}`)
    },
  })
  if (!book.download_allowed && !isAdmin) return null
  return (
    <Button
      asChild
      variant="secondary"
      size="icon"
      className="size-12 rounded-full dense:size-11"
      loading={download.isPending}
    >
      <a
        href={href}
        download
        aria-label="Unduh PDF"
        title="Unduh PDF"
        onClick={(event: MouseEvent) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          download.mutate()
        }}
      >
        <Download aria-hidden className="size-5" />
      </a>
    </Button>
  )
}
