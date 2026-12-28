import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { components } from '@/api/schema'
import { BookCover } from '@/components/BookCover'
import { BottomSheet } from '@/components/BottomSheet'
import { PrivateMark } from '@/components/PrivateMark'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { exclusive } from '@/features/annotations/data/exclusive'
import { useCurrentUser } from '@/features/auth/current-user'
import { readerPath, seriesNumber, type Book } from '@/features/book/book'
import { continueReadingQuery } from '@/features/home/queries'
import { asBook, isComplete, lastReadFirst, useOfflineBooks } from '@/features/offline/library'
import { openedFrom } from '@/lib/came-from-app'
import { useIsMobile } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import {
  bookMark,
  goalMark,
  isCelebrated,
  markCelebrated,
  sendCelebrated,
} from './celebrated'
import './celebration.css'
import type { Visit } from './Celebrations'
import { Ring, Streak, Week } from './parts'
import { refreshAchievements } from './queries'
import type { Achievements } from './streak'

type FinishedBook = components['schemas']['FinishedBook']

type Shown =
  | { kind: 'goal'; data: Achievements; book: Book | undefined }
  | { kind: 'book'; finished: FinishedBook }

const fromHome = openedFrom('/')

/** Yang sedang dibaca, yang terakhir lebih dulu; `null` selama belum diketahui. */
function useCurrentBook(isOffline: boolean): Book | undefined | null {
  const online = useQuery({ ...continueReadingQuery, enabled: !isOffline })
  const onDevice = useOfflineBooks(useCurrentUser().data?.id)
  if (!isOffline) return online.isFetching ? null : online.data?.items[0]
  if (onDevice === 'unreadable') return undefined
  if (!onDevice) return null
  return onDevice
    .filter(isComplete)
    .map(asBook)
    .sort(lastReadFirst)
    .find(({ progress }) => progress?.status === 'reading')
}

const isInterrupting = (visit: Visit) =>
  visit.isBusy ||
  visit.isUsed ||
  document.visibilityState !== 'visible' ||
  document.querySelector('[role=dialog], [role=alertdialog], [role=menu]') !== null

/**
 * Menampilkan yang menunggu, buku lebih dulu; sisanya pada kunjungan berikutnya. `waiting`: jawaban
 * yang memuatnya, atau `null`.
 */
export default function Celebration({
  waiting,
  visit,
  isOffline,
}: {
  waiting: Achievements | null
  visit: Visit
  isOffline: boolean
}) {
  const client = useQueryClient()
  const user = useCurrentUser().data?.id
  const book = useCurrentBook(isOffline)
  const [shown, setShown] = useState<Shown | null>(null)
  const [isOpen, setIsOpen] = useState(false)

  useEffect(() => {
    if (user === undefined || !waiting) return
    let isStale = false
    const { today, pages_today, goal, goal_celebrated, finished } = waiting

    /** Bergiliran dengan tab lain, dan ditandai sebelum tampil: hanya satu yang menampilkannya. */
    const choose = (): Shown | null => {
      if (isStale || isInterrupting(visit)) return null
      if (finished && !isCelebrated(user, bookMark(finished.book.id))) {
        markCelebrated(user, bookMark(finished.book.id))
        return { kind: 'book', finished }
      }
      // Tombolnya membuka buku itu.
      if (book === null) return null
      if (pages_today < goal || goal_celebrated || isCelebrated(user, goalMark(today))) return null
      markCelebrated(user, goalMark(today))
      return { kind: 'goal', data: waiting, book }
    }
    void exclusive(`celebrate.${user}`, async () => {
      const next = choose()
      if (!next) return
      visit.isUsed = true
      setShown(next)
      setIsOpen(true)
    })
      // Juga yang kemarin gagal terkirim.
      .then(() => sendCelebrated(client, user))
      .then((isSent) => isSent && refreshAchievements(client))
    return () => {
      isStale = true
    }
  }, [client, user, waiting, visit, book])

  if (!shown) return null
  const surface = { open: isOpen, onClose: () => setIsOpen(false) }
  return shown.kind === 'goal' ? (
    <GoalReached {...surface} data={shown.data} book={shown.book} />
  ) : (
    <BookFinished {...surface} {...shown.finished} />
  )
}

interface SurfaceProps {
  open: boolean
  onClose: () => void
}

/** Tanpa menggulir: di layar pendek tombolnya di bawah, sedangkan isinya dibaca dari atas. */
function focusAction(event: Event) {
  const action = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-autofocus]')
  if (!action) return
  event.preventDefault()
  action.focus({ preventScroll: true })
}

/** Sheet bawah di ponsel, dialog di layar lebar. */
function Surface({
  title,
  open,
  onClose,
  describedBy,
  children,
}: SurfaceProps & {
  title: string
  /** Dibacakan pembaca layar bersama judulnya. */
  describedBy: string
  children: ReactNode
}) {
  if (useIsMobile()) {
    return (
      <BottomSheet
        title={title}
        open={open}
        onClose={onClose}
        onOpenAutoFocus={focusAction}
        aria-describedby={describedBy}
      >
        <div className="overflow-y-auto px-5 pt-1 pb-6">{children}</div>
      </BottomSheet>
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        onOpenAutoFocus={focusAction}
        aria-describedby={describedBy}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-0">{children}</DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function GoalReached({
  data,
  book,
  ...surface
}: SurfaceProps & { data: Achievements; book: Book | undefined }) {
  const id = useId()
  const { pages_today: pages, goal } = data
  return (
    <Surface title="Target hari ini tercapai" describedBy={`${id}ring ${id}streak`} {...surface}>
      <Burst>
        <span id={`${id}ring`} className="grid size-2/3">
          <Ring value={1} label={`${pages} dari ${goal} halaman hari ini`} stroke={7}>
            <span className="text-5xl font-bold tracking-tight tabular-nums [@media(height<44rem)]:text-3xl">
              {pages}
            </span>
            <span className="mt-2 text-sm text-muted-foreground [@media(height<44rem)]:hidden">
              dari {goal} halaman
            </span>
          </Ring>
        </span>
      </Burst>
      <div className="mt-2 rounded-2xl border p-4">
        <div id={`${id}streak`}>
          <Streak data={data} />
        </div>
        <Week data={data} className="mt-3" />
      </div>
      <Actions
        action={
          book?.progress && {
            to: readerPath(book.id),
            text: `Lanjut dari halaman ${book.progress.page}`,
          }
        }
        later="Cukup untuk hari ini"
        onClose={surface.onClose}
      />
    </Surface>
  )
}

function BookFinished({
  book,
  days,
  next_in_series: next,
  ...surface
}: SurfaceProps & FinishedBook) {
  const id = useId()
  return (
    <Surface title="Buku selesai" describedBy={id} {...surface}>
      <Burst>
        <BookCover book={book} eager className="w-[36%]" />
      </Burst>
      <div id={id} className="mt-1 text-center">
        <p className="text-lg leading-snug font-semibold text-balance wrap-anywhere">
          {book.title}
        </p>{' '}
        <p className="mt-1 text-sm text-muted-foreground">
          {book.page_count} halaman{days !== null && ` dalam ${days} hari`}
        </p>
      </div>
      {next && (
        <div className="mt-5 flex flex-wrap items-center gap-4 border-t pt-5">
          <BookCover book={next} eager className="w-14 shrink-0 rounded-sm" />
          {/* Dengan huruf sangat besar di layar sempit: di bawah sampulnya. */}
          <div className="min-w-24 flex-1">
            <p className="text-sm text-muted-foreground">Berikutnya di seri ini</p>
            <p className="leading-snug font-semibold wrap-anywhere">{next.title}</p>
            <p className="text-sm wrap-anywhere text-muted-foreground">
              {`${next.series} ${seriesNumber(next)}`.trim()}
            </p>
            {next.is_private && <PrivateMark className="mt-1.5" />}
          </div>
        </div>
      )}
      <Actions
        action={
          next && {
            to: readerPath(next.id),
            text: `${next.progress?.status === 'reading' ? 'Lanjutkan' : 'Mulai'} buku ${seriesNumber(next)}`.trim(),
          }
        }
        later={next ? 'Nanti saja' : 'Tutup'}
        onClose={surface.onClose}
      />
    </Surface>
  )
}

/** Dengan huruf besar di layar sempit, tulisannya menjadi dua baris. */
const PILL = 'h-auto min-h-11 rounded-full py-2 whitespace-normal dense:h-auto dense:min-h-9'
const MAIN_PILL = cn(PILL, 'min-h-12 dense:min-h-11')

/** Tanpa buku untuk dibuka, tombol tutupnya yang utama. */
function Actions({
  action,
  later,
  onClose,
}: {
  action: { to: string; text: string } | null | undefined
  later: string
  onClose: () => void
}) {
  return (
    <div className="mt-5 grid grid-cols-1 gap-2">
      {action && (
        <Button asChild size="lg" className={MAIN_PILL}>
          <Link data-autofocus to={action.to} state={fromHome}>
            {action.text}
          </Link>
        </Button>
      )}
      <Button
        data-autofocus={action ? undefined : ''}
        variant={action ? 'ghost' : 'default'}
        size={action ? 'default' : 'lg'}
        className={action ? PILL : MAIN_PILL}
        onClick={onClose}
      >
        {later}
      </Button>
    </div>
  )
}

const INKS = ['yellow', 'green', 'blue', 'red']

function Burst({ children }: { children: ReactNode }) {
  return (
    <div className="relative mx-auto grid aspect-square w-60 max-w-full place-items-center [@media(height<44rem)]:w-44">
      <svg
        viewBox="-100 -100 200 200"
        aria-hidden
        className="agam-burst pointer-events-none absolute inset-0 size-full"
      >
        {Array.from({ length: 20 }, (_, index) => (
          <path
            key={index}
            pathLength={1}
            d={index % 2 ? 'M0-72v-10' : 'M0-72v-21'}
            stroke={`var(--highlight-${INKS[index % 4]})`}
            strokeWidth="6"
            transform={`rotate(${index * 18})`}
          />
        ))}
      </svg>
      {children}
    </div>
  )
}
