import { useQuery } from '@tanstack/react-query'
import { Bookmark, BookX, NotebookPen } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { BackLink } from '@/components/BackLink'
import { BookCover } from '@/components/BookCover'
import { LoadFailed } from '@/components/LoadFailed'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { LAZY } from '@/features/annotations/AnnotationRows'
import { HIGHLIGHT_COLORS } from '@/features/annotations/engine/color'
import { Markdown } from '@/features/annotations/markdown/Markdown'
import type { BookAnnotations } from '@/features/annotations-page/queries'
import { bookPath } from '@/features/book/book'
import { bookQuery, type BookDetail } from '@/features/book/queries'
import { openedFrom } from '@/lib/came-from-app'
import { usePageTitle } from '@/lib/use-page-title'
import { userAnnotationsPath, userPath } from '../paths'
import { Nothing, RowsSkeleton, TAB_TITLE, UserNotFound, Visibility } from './parts'
import { idIn, isGone, userBookAnnotationsQuery, userQuery } from './queries'

/**
 * Anotasi pengguna lain di satu buku, juga yang privat. Semuanya tertulis lengkap di sini, karena
 * reader hanya menampilkan anotasi sendiri dan yang publik.
 */
export function Component() {
  const { userId, bookId } = useParams()
  const [user, book] = [idIn(userId), idIn(bookId)]
  if (!user) return <UserNotFound />
  if (!book) return <BookNotFound userId={user} />
  return <Page key={`${user}/${book}`} userId={user} bookId={book} />
}

function Page({ userId, bookId }: { userId: number; bookId: number }) {
  usePageTitle(TAB_TITLE)
  const queries = [
    useQuery(userQuery(userId)),
    useQuery(bookQuery(bookId)),
    useQuery(userBookAnnotationsQuery(userId, bookId)),
  ] as const
  const [user, book, annotations] = queries
  if (isGone(user.error)) return <UserNotFound />
  if (isGone(book.error) || isGone(annotations.error)) return <BookNotFound userId={userId} />
  const failed = queries.find(({ data, error }) => !data && error)
  return (
    <>
      <div className="mb-4">
        <BackLink to={userPath(userId, 'annotations')}>Anotasi pengguna</BackLink>
      </div>
      {user.data && book.data && annotations.data ? (
        <>
          <Header book={book.data} userId={userId} name={user.data.display_name} />
          <List annotations={annotations.data} />
        </>
      ) : failed ? (
        <LoadFailed
          title="Anotasi gagal dimuat"
          error={failed.error}
          isFetching={queries.some(({ isFetching }) => isFetching)}
          onRetry={() => {
            for (const { data, refetch } of queries) if (!data) void refetch()
          }}
        />
      ) : (
        <RowsSkeleton label="Memuat anotasi…" />
      )}
    </>
  )
}

function Header({ book, userId, name }: { book: BookDetail; userId: number; name: string }) {
  return (
    <header className="mb-6 flex items-center gap-4">
      <BookCover book={book} eager className="w-16 shrink-0 rounded-md" />
      <div className="min-w-0">
        <h1 className="line-clamp-3 text-xl font-bold tracking-tight break-words md:text-2xl">
          {book.title}
        </h1>
        <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">Anotasi {name}</p>
        <Link
          to={bookPath(book.id)}
          state={openedFrom(userAnnotationsPath(userId, book.id))}
          className="inline-flex min-h-11 items-center text-sm text-muted-foreground underline decoration-border decoration-1 underline-offset-4 hover:decoration-current dense:min-h-9"
        >
          Lihat detail buku
        </Link>
      </div>
    </header>
  )
}

/** Semua jenis dalam satu daftar, urut halaman seperti di bukunya. */
function List({ annotations }: { annotations: BookAnnotations }) {
  const rows = useMemo(() => {
    const { bookmarks, highlights, page_notes } = annotations
    return [
      ...bookmarks.map(({ id, page, label }) => ({
        page,
        row: (
          <Row
            key={`b${id}`}
            kind="Bookmark"
            page={page}
            mark={<Bookmark aria-hidden className="mt-1 size-4 fill-current text-primary" />}
          >
            {label && <p className="leading-relaxed wrap-anywhere">{label}</p>}
          </Row>
        ),
      })),
      ...highlights.map(({ id, page, color, quote, note, is_public }) => ({
        page,
        row: (
          <Row
            key={`h${id}`}
            kind={`Highlight ${HIGHLIGHT_COLORS.find((item) => item.id === color)?.label.toLowerCase()}`}
            page={page}
            isPublic={is_public}
            mark={
              <span
                aria-hidden
                className="mx-1.5 w-1 rounded-full"
                style={{ backgroundColor: `var(--highlight-${color})` }}
              />
            }
          >
            <blockquote className="leading-relaxed wrap-anywhere">{quote}</blockquote>
            {note && <Markdown source={note.body} className="mt-2 text-sm text-muted-foreground" />}
          </Row>
        ),
      })),
      ...page_notes.map(({ id, page, body, is_public }) => ({
        page,
        row: (
          <Row
            key={`n${id}`}
            kind="Catatan"
            page={page}
            isPublic={is_public}
            mark={<NotebookPen aria-hidden className="mt-1 size-4 text-primary" />}
          >
            <Markdown source={body} />
          </Row>
        ),
      })),
    ].sort((a, b) => a.page - b.page)
  }, [annotations])
  if (rows.length === 0) return <Nothing>Belum ada anotasi di buku ini.</Nothing>
  return (
    <ul aria-label="Anotasi" className="max-w-3xl divide-y border-t">
      {rows.map(({ row }) => row)}
    </ul>
  )
}

function Row(props: {
  kind: string
  page: number
  /** Kosong untuk bookmark, yang selalu privat. */
  isPublic?: boolean
  mark: ReactNode
  children: ReactNode
}) {
  return (
    <li className={LAZY}>
      <div className="flex gap-3 py-4">
        <span className="flex shrink-0">{props.mark}</span>
        <div className="max-w-prose min-w-0 flex-1">
          {props.children}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-muted-foreground first:mt-0.5">
            {props.kind} <span aria-hidden>·</span> Halaman {props.page} <span aria-hidden>·</span>
            <Visibility isPublic={props.isPublic ?? false} />
          </p>
        </div>
      </div>
    </li>
  )
}

function BookNotFound({ userId }: { userId: number }) {
  return (
    <StatusMessage
      icon={BookX}
      title="Buku tidak ditemukan"
      description="Buku ini mungkin sudah dihapus, begitu juga anotasinya."
    >
      <Button asChild className="rounded-full">
        <Link to={userPath(userId, 'annotations')}>Lihat anotasi pengguna ini</Link>
      </Button>
    </StatusMessage>
  )
}
