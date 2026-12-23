import { NotebookPen } from 'lucide-react'
import { memo } from 'react'
import { Link } from 'react-router'
import { BookCover } from '@/components/BookCover'
import { LAZY, PageNumber, ROW } from '@/features/annotations/AnnotationRows'
import { Markdown } from '@/features/annotations/markdown/Markdown'
import { plainText } from '@/features/annotations/markdown/parse'
import { readerLinkTo } from '@/features/annotations/reader-link'
import { bookPath } from '@/features/book/book'
import { fromApp } from '@/lib/came-from-app'
import { cn } from '@/lib/utils'
import { itemKey, type BookGroup } from './groups'
import type { AnnotationSearchItem } from './queries'

/** Anotasi satu buku. */
export const AnnotationGroup = memo(function AnnotationGroup({
  group: { book, items },
}: {
  group: BookGroup
}) {
  return (
    <section aria-label={book.title}>
      <h2 className="mb-1 px-2.5">
        <Link
          to={bookPath(book.id)}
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
          <Row key={itemKey(item)} item={item} />
        ))}
      </ul>
    </section>
  )
})

/** Seluruh baris membuka reader, kecuali tautan di dalam catatannya. */
const OPENS = 'outline-none after:absolute after:inset-0 after:rounded-lg after:content-[""]'
const FOCUS =
  'has-[[data-opens]:focus-visible]:outline-2 has-[[data-opens]:focus-visible]:outline-ring'

function Row({ item }: { item: AnnotationSearchItem }) {
  const { page, is_public } = item.type === 'highlight' ? item.highlight : item.note
  return (
    <li className={LAZY}>
      <div className={cn(ROW, 'relative py-3', FOCUS)}>
        {item.type === 'highlight' ? (
          <>
            <span
              aria-hidden
              className="w-1 shrink-0 rounded-full"
              style={{ backgroundColor: `var(--highlight-${item.highlight.color})` }}
            />
            <div className="max-w-prose min-w-0 flex-1">
              <Link
                data-opens
                to={readerLinkTo(item.book.id, page, { type: 'highlight', id: item.highlight.id })}
                state={fromApp}
                className={OPENS}
              >
                <span className="line-clamp-6 leading-relaxed wrap-anywhere">
                  {item.highlight.quote}
                </span>
              </Link>
              {item.highlight.note && (
                <NoteText
                  body={item.highlight.note.body}
                  className="mt-1.5 text-sm text-muted-foreground"
                />
              )}
            </div>
          </>
        ) : (
          <>
            <NotebookPen aria-hidden className="mt-1 size-4 shrink-0 text-primary" />
            <div className="max-w-prose min-w-0 flex-1">
              <Link
                data-opens
                to={readerLinkTo(item.book.id, page, { type: 'note', id: item.note.id })}
                state={fromApp}
                className={OPENS}
              >
                <span className="sr-only">Buka catatan di halaman {page}</span>
              </Link>
              <NoteText body={item.note.body} />
            </div>
          </>
        )}
        <span className="ml-auto">
          <PageNumber page={page} isPublic={is_public} />
        </span>
      </div>
    </li>
  )
}

const isLong = (body: string) => body.length > 500 || body.split('\n').length > 8

/** Yang panjang hanya awalnya, tanpa format; selengkapnya ada di reader. */
function NoteText({ body, className }: { body: string; className?: string }) {
  if (isLong(body))
    return (
      <p className={cn('line-clamp-6 leading-relaxed wrap-anywhere', className)}>
        {plainText(body)}
      </p>
    )
  return (
    <Markdown
      source={body}
      className={cn('pointer-events-none relative z-1 [&_a]:pointer-events-auto', className)}
    />
  )
}
