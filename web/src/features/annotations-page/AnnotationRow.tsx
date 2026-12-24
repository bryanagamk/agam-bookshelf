import { Bookmark as BookmarkIcon, NotebookPen } from 'lucide-react'
import { Link } from 'react-router'
import { LAZY, PageNumber, ROW } from '@/features/annotations/AnnotationRows'
import { Markdown } from '@/features/annotations/markdown/Markdown'
import { plainText } from '@/features/annotations/markdown/parse'
import { readerLinkTo, readerPageLink } from '@/features/annotations/reader-link'
import { openedFrom } from '@/lib/came-from-app'
import { cn } from '@/lib/utils'
import type { RowItem } from './groups'
import type { Bookmark } from './queries'

/** Seluruh baris membuka reader, kecuali tautan di dalam catatannya. */
const OPENS = 'outline-none after:absolute after:inset-0 after:rounded-lg after:content-[""]'
const FOCUS =
  'has-[[data-opens]:focus-visible]:outline-2 has-[[data-opens]:focus-visible]:outline-ring'
const BOX = cn(ROW, 'relative py-3', FOCUS)

interface Origin {
  /** Alamat halaman yang memuat baris ini, untuk tombol kembali di reader. */
  from: string
}

export function AnnotationRow({
  bookId,
  item,
  from,
}: { bookId: number; item: RowItem } & Origin) {
  const { page, is_public } = item.type === 'highlight' ? item.highlight : item.note
  return (
    <li className={LAZY}>
      <div className={BOX}>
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
                to={readerLinkTo(bookId, page, { type: 'highlight', id: item.highlight.id })}
                state={openedFrom(from)}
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
                to={readerLinkTo(bookId, page, { type: 'note', id: item.note.id })}
                state={openedFrom(from)}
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

export function BookmarkRow({
  bookmark: { book_id, page, label },
  from,
}: { bookmark: Bookmark } & Origin) {
  return (
    <li className={LAZY}>
      <div className={BOX}>
        <BookmarkIcon aria-hidden className="mt-1 size-4 shrink-0 fill-current text-primary" />
        <Link
          data-opens
          to={readerPageLink(book_id, page)}
          state={openedFrom(from)}
          className={cn(OPENS, 'max-w-prose min-w-0 flex-1')}
        >
          <span className="line-clamp-3 leading-relaxed wrap-anywhere">
            {label || `Halaman ${page}`}
          </span>
        </Link>
        {label && <PageNumber page={page} />}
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
