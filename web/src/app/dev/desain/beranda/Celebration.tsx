import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { BottomSheet } from '@/components/BottomSheet'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Book } from '@/features/book/book'
import { useIsMobile } from '@/lib/use-media-query'
import { paths, type Reading } from './data'
import { Burst, GoalRing, Streak, Week } from './parts'

/** Sheet bawah di ponsel, dialog di layar lebar. */
export function Surface(props: {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
}) {
  const { title, open, onClose, children } = props
  if (useIsMobile()) {
    return (
      <BottomSheet title={title} open={open} onClose={onClose}>
        <div className="overflow-y-auto px-5 pt-1 pb-6">{children}</div>
      </BottomSheet>
    )
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
      </DialogContent>
    </Dialog>
  )
}

interface CelebrationProps {
  open: boolean
  onClose: () => void
  book: Book
}

export function GoalReached({ reading, book, ...sheet }: CelebrationProps & { reading: Reading }) {
  return (
    <Surface title="Target hari ini tercapai" {...sheet}>
      <Burst className="mx-auto size-60 [@media(height<44rem)]:size-44">
        <GoalRing big reading={reading} className="size-2/3 [@media(height<44rem)]:[&_.text-5xl]:text-3xl [@media(height<44rem)]:[&_.text-sm]:hidden" />
      </Burst>
      <div className="mt-2 rounded-2xl border p-4">
        <Streak reading={reading} />
        <Week reading={reading} className="mt-3" />
      </div>
      <Actions onClose={sheet.onClose} later="Cukup untuk hari ini">
        Lanjut dari halaman {book.progress!.page}
      </Actions>
    </Surface>
  )
}

export function BookFinished({ book, next, ...sheet }: CelebrationProps & { next: Book }) {
  return (
    <Surface title="Buku selesai" {...sheet}>
      <Burst className="mx-auto size-60 [@media(height<44rem)]:size-44">
        <BookCover book={book} eager className="w-[36%]" />
      </Burst>
      <p className="mt-1 text-center text-lg leading-snug font-semibold text-balance">
        {book.title}
      </p>
      <p className="mt-1 text-center text-sm text-muted-foreground">
        {book.page_count} halaman dalam 9 hari
      </p>
      <div className="mt-5 flex items-center gap-4 border-t pt-5">
        <BookCover book={next} eager className="w-14 shrink-0 rounded-sm" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">Berikutnya di seri ini</p>
          <p className="leading-snug font-semibold">{next.title}</p>
          <p className="text-sm text-muted-foreground">
            {next.series} #{next.series_index}
          </p>
        </div>
      </div>
      <Actions onClose={sheet.onClose} later="Nanti saja">
        Mulai buku #{next.series_index}
      </Actions>
    </Surface>
  )
}

const Actions = (props: { onClose: () => void; later: string; children: ReactNode }) => (
  <div className="mt-5 grid gap-2">
    <Button asChild size="lg" className="rounded-full">
      <Link data-autofocus to={paths.reader}>{props.children}</Link>
    </Button>
    <Button variant="ghost" className="rounded-full" onClick={props.onClose}>
      {props.later}
    </Button>
  </div>
)
