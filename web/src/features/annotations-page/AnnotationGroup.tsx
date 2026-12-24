import { memo } from 'react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { fromApp } from '@/lib/came-from-app'
import { AnnotationRow } from './AnnotationRow'
import { itemKey, type BookGroup } from './groups'
import { annotationsPath, bookAnnotationsPath } from './params'

/** Hasil pencarian dari satu buku. */
export default memo(function AnnotationGroup({
  group: { book, items },
}: {
  group: BookGroup
}) {
  return (
    <section aria-label={book.title}>
      <h2 className="mb-1 px-2.5">
        <Link
          to={bookAnnotationsPath(book.id)}
          state={fromApp}
          className="group inline-flex min-h-11 max-w-full items-center gap-3 rounded-md"
        >
          <BookCover book={{ ...book, authors: [] }} className="w-9 shrink-0 rounded-sm" />
          <span className="line-clamp-2 font-semibold break-words decoration-1 underline-offset-4 group-hover:underline">
            {book.title}
          </span>
        </Link>
      </h2>
      <ul>
        {items.map((item) => (
          <AnnotationRow
            key={itemKey(item)}
            bookId={book.id}
            item={item}
            from={annotationsPath}
          />
        ))}
      </ul>
    </section>
  )
})
