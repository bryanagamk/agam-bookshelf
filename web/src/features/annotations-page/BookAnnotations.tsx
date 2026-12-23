import { Link } from 'react-router'
import type { BookDetail } from '@/features/book/queries'
import { fromApp } from '@/lib/came-from-app'
import { countsText, countTotal } from './counts'
import { annotationsPath } from './params'
import { TransferButtons } from './TransferButtons'

/** Bagian di halaman detail buku. */
export function BookAnnotations({ book }: { book: BookDetail }) {
  const counts = book.my_annotation_counts
  return (
    <section aria-labelledby="anotasi-anda" className="mt-8 max-md:text-left">
      <h2 id="anotasi-anda" className="font-semibold">
        Anotasi Anda
      </h2>
      {/* Bookmark tidak tampil di halaman Anotasi. */}
      {counts.highlights + counts.notes > 0 ? (
        <Link
          to={annotationsPath({ book: book.id })}
          state={fromApp}
          className="inline-flex min-h-11 items-center text-sm underline decoration-border decoration-1 underline-offset-4 hover:decoration-current dense:min-h-9"
        >
          {countsText(counts)}
        </Link>
      ) : (
        <p className="py-2 text-sm text-muted-foreground">
          {countsText(counts) || 'Belum ada di buku ini.'}
        </p>
      )}
      <div className="mt-1 flex flex-wrap gap-2">
        <TransferButtons bookId={book.id} canExport={countTotal(counts) > 0} />
      </div>
    </section>
  )
}
