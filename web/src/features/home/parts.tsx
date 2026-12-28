import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { PrivateMark } from '@/components/PrivateMark'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { bookPath, readerPath, seriesNumber, shownPercent, type Book } from '@/features/book/book'
import { OfflineMark } from '@/features/offline/OfflineMark'
import { cn } from '@/lib/utils'
import { fromHome } from './from-home'

export function Section({
  title,
  description,
  link,
  children,
}: {
  title: string
  description?: string
  /** `label`: lanjutan "Lihat semua" untuk pembaca layar. */
  link?: false | { to: string; label: string }
  children: ReactNode
}) {
  const id = useId()
  return (
    <section
      aria-labelledby={id}
      tabIndex={-1}
      className="mt-10 outline-none first:mt-0 md:mt-14"
    >
      <div className="mb-4 flex min-h-7 flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2 id={id} className="text-xl font-bold tracking-tight">
            {title}
          </h2>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
        {link && (
          <Link
            to={link.to}
            className="relative shrink-0 text-sm font-medium text-primary after:absolute after:-inset-x-2 after:-inset-y-3 hover:underline"
          >
            Lihat semua <span className="sr-only">{link.label}</span>
          </Link>
        )}
      </div>
      {children}
    </section>
  )
}

/** Tanpa judul sendiri: isinya sudah mengatakannya. */
export const TodaySection = ({ children }: { children: ReactNode }) => (
  <section aria-label="Pencapaian" tabIndex={-1} className="min-w-0 outline-none">
    {children}
  </section>
)

/** Paling atas: buku, lalu kartu hari ini di bawahnya, atau di sebelahnya di layar lebar. */
export function Top({ lead, today }: { lead: ReactNode; today: ReactNode }) {
  if (!lead && !today) return null
  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-x-10 gap-y-7',
        lead && today && 'lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start',
        !lead && 'lg:max-w-88',
      )}
    >
      {lead}
      {today}
    </div>
  )
}

/** Isi satu bagian yang gagal dimuat; bagian lain tetap tampil. */
export function SectionFailed({
  text,
  isFetching,
  onRetry,
}: {
  text: string
  isFetching: boolean
  onRetry: () => void
}) {
  const row = useRef<HTMLParagraphElement>(null)
  // Berhasil dimuat: tombolnya hilang, dan fokusnya pindah ke bagian yang kini berisi. Bila ternyata
  // kosong, bagiannya sendiri ikut hilang.
  useLayoutEffect(() => {
    const element = row.current
    const section = element?.closest('section')
    return () => {
      if (!element?.contains(document.activeElement)) return
      section?.focus({ preventScroll: true })
      queueMicrotask(() => {
        if (!section?.isConnected) document.getElementById('main')?.focus({ preventScroll: true })
      })
    }
  }, [])
  return (
    <p ref={row} role="alert" className="flex min-h-11 items-center gap-3 text-sm dense:min-h-9">
      {text}
      <Button
        variant="link"
        className="px-0 dense:px-0"
        loading={isFetching}
        onClick={onRetry}
      >
        Coba lagi
      </Button>
    </p>
  )
}

/** Sampul dan judul membuka halaman bukunya, tombolnya langsung ke reader. */
export function Hero({ book, isSaved }: { book: Book; isSaved: boolean }) {
  return (
    <div className="flex items-stretch gap-5 md:gap-7">
      <Link
        to={bookPath(book.id)}
        state={fromHome}
        tabIndex={-1}
        aria-hidden
        className="group/cover relative shrink-0 self-start"
        data-marked={isSaved ? '' : undefined}
      >
        <BookCover book={book} eager className="w-28 md:w-44" />
        {isSaved && <OfflineMark className="absolute bottom-2 left-2 z-1" />}
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <h3 className="relative text-lg leading-snug font-semibold break-words md:text-2xl">
          {/* Sasaran sentuhnya lebih ke bawah: di atasnya ada "Lihat semua". */}
          <Link
            to={bookPath(book.id)}
            state={fromHome}
            className="line-clamp-3 after:absolute after:inset-x-0 after:-top-1 after:-bottom-4 hover:underline"
          >
            {book.title}
          </Link>
        </h3>
        <p className="mt-1 line-clamp-1 text-sm break-all text-muted-foreground md:text-base">
          {book.series ? `${book.series} ${seriesNumber(book)}` : book.authors.join(', ')}
        </p>
        {isSaved && <span className="sr-only">Tersimpan offline</span>}
        {book.is_private && <PrivateMark className="mt-2 self-start" />}
        <div className="mt-auto pt-3">
          {book.progress?.status === 'reading' ? (
            <>
              <PercentBar progress={book.progress} />
              <p className="mt-1 text-sm text-muted-foreground max-[22rem]:hidden">
                Halaman {book.progress.page} dari {book.page_count}
              </p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{book.page_count} halaman</p>
          )}
          <Button
            asChild
            className="mt-3 w-full rounded-full md:w-auto md:px-8 dense:h-11 dense:px-8"
          >
            <Link to={readerPath(book.id)} state={fromHome}>
              {book.progress?.status === 'reading' ? 'Lanjutkan' : 'Mulai membaca'}
              <span className="sr-only">: {book.title}</span>
            </Link>
          </Button>
        </div>
      </div>
    </div>
  )
}

export const PercentBar = ({
  progress,
  className,
}: {
  progress: NonNullable<Book['progress']>
  className?: string
}) => (
  <span className={cn('flex items-center gap-3 text-sm', className)}>
    <Progress value={shownPercent(progress)} aria-label="Progres baca" className="h-1 max-w-72" />
    <span className="font-medium tabular-nums">{shownPercent(progress)}%</span>
  </span>
)
