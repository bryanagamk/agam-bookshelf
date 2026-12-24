import { Link } from 'react-router'
import { bookPath } from '@/features/book/book'
import type { BookDetail } from '@/features/book/queries'
import { openedFrom } from '@/lib/came-from-app'
import { countsText, countTotal } from './counts'
import { bookAnnotationsPath } from './params'
import { TransferButtons } from './TransferButtons'

/** Bagian di halaman detail buku. */
export function BookAnnotations({ book }: { book: BookDetail }) {
  const counts = book.my_annotation_counts
  return (
    <section aria-labelledby="anotasi-anda" className="mt-8 max-md:text-left">
      <h2 id="anotasi-anda" className="font-semibold">
        Anotasi Anda
      </h2>
      {countTotal(counts) > 0 ? (
        <Link
          to={bookAnnotationsPath(book.id)}
          state={openedFrom(bookPath(book.id))}
          className="inline-flex min-h-11 items-center text-sm underline decoration-border decoration-1 underline-offset-4 hover:decoration-current dense:min-h-9"
        >
          {countsText(counts)}
        </Link>
      ) : (
        <p className="py-2 text-sm text-muted-foreground">Belum ada di buku ini.</p>
      )}
      <div className="mt-1 flex flex-wrap gap-2">
        <TransferButtons bookId={book.id} canExport={countTotal(counts) > 0} />
      </div>
    </section>
  )
}
