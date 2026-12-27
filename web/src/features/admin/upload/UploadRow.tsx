import { Check, ChevronRight, CopyCheck, FileText, LoaderCircle, RotateCw, X } from 'lucide-react'
import { memo, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { PrivateMark } from '@/components/PrivateMark'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { bookPath } from '@/features/book/book'
import { uploadPath } from '@/features/admin/paths'
import { openedFrom } from '@/lib/came-from-app'
import { useKeepFocus } from './use-keep-focus'
import { formatBytes, formatLoaded, percentOf } from './format'
import { canCancel, canRetry, isActive, type UploadItem, type UploadQueue } from './upload-queue'

const INFO_SOURCE = { crossref: 'Crossref', google_books: 'Google Books', open_library: 'Open Library' }

/** Hanya baris yang berubah yang digambar ulang: progres datang puluhan kali per detik. */
export const UploadRow = memo(function UploadRow({
  item,
  queue,
}: {
  item: UploadItem
  queue: UploadQueue
}) {
  const close = useRef<HTMLButtonElement>(null)
  const keepFocus = useKeepFocus<HTMLLIElement>()
  const { state } = item
  const name = item.name.replace(/\.pdf$/i, '')

  if (state.step === 'done') {
    const { book } = state
    return (
      <li {...keepFocus}>
        <Link
          to={bookPath(book.id)}
          state={openedFrom(uploadPath)}
          className="group flex items-center gap-4 rounded-md py-3"
        >
          <BookCover
            // Yang baru dibuat sudah ada di sini; milik buku lama diambil dari server.
            book={{ ...book, cover_url: (!state.duplicate && item.coverUrl) || book.cover_url }}
            className="w-12 shrink-0 rounded-sm"
          />
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 leading-snug font-semibold break-words group-hover:underline">
              {book.title}
            </span>
            <span className="mt-1 flex items-start gap-1.5 text-sm">
              {state.duplicate ? (
                <CopyCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              ) : (
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" strokeWidth={3} />
              )}
              {state.duplicate
                ? 'Sudah ada di perpustakaan'
                : state.withoutCover
                  ? 'Ditambahkan, tanpa sampul'
                  : 'Ditambahkan'}
              {state.infoSource && ` · info dari ${INFO_SOURCE[state.infoSource]}`}
              {item.isPrivate && !book.is_private && ' · terlihat oleh semua pembaca'}
            </span>
            {' '}
            {book.is_private && <PrivateMark className="mt-1.5" />}
            {book.title !== name && (
              <span className="mt-0.5 line-clamp-1 text-[0.8125rem] break-all text-muted-foreground">
                {item.name}
              </span>
            )}
          </span>
          <ChevronRight aria-hidden className="mr-3 size-5 shrink-0 text-muted-foreground" />
        </Link>
      </li>
    )
  }

  return (
    <li {...keepFocus} className="flex items-center gap-4 py-3">
      {item.coverUrl === undefined ? (
        <span
          aria-hidden
          className="grid aspect-2/3 w-12 shrink-0 place-items-center rounded-sm bg-secondary text-muted-foreground"
        >
          <FileText className="size-5" />
        </span>
      ) : (
        <BookCover
          book={{ id: item.id, title: name, authors: [], cover_url: item.coverUrl }}
          eager
          className="w-12 shrink-0 rounded-sm"
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 leading-snug font-semibold break-words">{name}</p>
        {item.isPrivate && <PrivateMark className="mt-1" />}
        <Status item={item} name={name} />
        {canRetry(item) && (
          <Button
            variant="secondary"
            size="sm"
            className="mt-2 rounded-full"
            onClick={() => {
              queue.retry(item.id)
              close.current?.focus()
            }}
          >
            <RotateCw aria-hidden />
            Coba lagi
            <span className="sr-only">mengunggah {name}</span>
          </Button>
        )}
      </div>
      {(canCancel(item) || !isActive(item)) && (
        <Button
          ref={close}
          variant="ghost"
          size="icon"
          className="shrink-0 rounded-full text-muted-foreground"
          aria-label={isActive(item) ? `Batalkan ${name}` : `Hapus ${name} dari daftar`}
          onClick={() => {
            if (isActive(item)) return queue.cancel(item.id)
            queue.remove(item.id)
            document.getElementById('main')?.focus({ preventScroll: true })
          }}
        >
          <X aria-hidden />
        </Button>
      )}
    </li>
  )
})

function Status({ item: { state, size }, name }: { item: UploadItem; name: string }) {
  switch (state.step) {
    case 'waiting':
      return <Line>Menunggu giliran · {formatBytes(size)}</Line>
    case 'preparing':
      return <Line busy>Menyiapkan sampul…</Line>
    case 'uploading': {
      const percent = percentOf(state.loaded, size)
      return (
        <>
          <Progress value={percent} aria-label={`Unggahan ${name}`} className="mt-2.5" />
          <Line>
            {percent}% · {formatLoaded(state.loaded, size)}
          </Line>
        </>
      )
    }
    case 'retrying':
      return <Line busy>{state.disconnected ? 'Terputus, mencoba lagi…' : 'Mencoba lagi…'}</Line>
    case 'uploaded':
      return <Line>Terkirim, menunggu diproses</Line>
    case 'processing':
      return <Line busy>Memproses buku dan mencari infonya…</Line>
    case 'cancelled':
      return <Line>Dibatalkan</Line>
    case 'failed':
      return <p className="mt-1 text-sm break-words text-destructive">{state.message}</p>
  }
}

function Line({ busy = false, children }: { busy?: boolean; children: ReactNode }) {
  return (
    <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground tabular-nums">
      {busy && (
        <LoaderCircle aria-hidden className="size-4 shrink-0 text-primary motion-safe:animate-spin" />
      )}
      <span>{children}</span>
    </p>
  )
}
