import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookX, ChevronLeft, LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { BootHold } from '@/app/boot'
import { LoadFailed } from '@/components/LoadFailed'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { AnnotatedReader } from '@/features/annotations/AnnotatedReader'
import { readReaderLink } from '@/features/annotations/reader-link'
import { currentUserQuery, useCurrentUser } from '@/features/auth/current-user'
import { bookPath } from '@/features/book/book'
import { catalogPath } from '@/features/catalog/catalog-path'
import { cameFromApp, originOf } from '@/lib/came-from-app'
import { usePageTitle } from '@/lib/use-page-title'
import type { PdfReaderHandle } from './DocumentView'
import { useOpening, useProgressSync, type Opening } from './progress/useProgressSync'
import { ReaderAction } from './ReaderAction'
import { useReadingRecord } from './reading/useReadingRecord'

/** Reads the book's file, from the page where the user was on any device. */
export function Component() {
  const { bookId = '' } = useParams()
  const { data: user } = useCurrentUser()
  return (
    <main id="main" tabIndex={-1} className="h-dvh outline-none">
      {!/^[1-9]\d{0,14}$/.test(bookId) ? (
        <BookNotFound />
      ) : (
        user && <Book key={`${user.id}/${bookId}`} userId={user.id} bookId={Number(bookId)} />
      )}
    </main>
  )
}

function Book({ userId, bookId }: { userId: number; bookId: number }) {
  const { data: opening, error, isFetching, refetch } = useOpening(userId, bookId)
  if (opening) return <Reader userId={userId} bookId={bookId} opening={opening} />
  if (error instanceof ApiError && error.status === 404) return <BookNotFound />
  if (error) {
    // Opening at page 1 instead would overwrite the position that could not be loaded.
    return (
      <LoadFailed
        page
        title="Posisi baca gagal dimuat"
        error={error}
        isFetching={isFetching}
        onRetry={() => void refetch()}
      >
        <Button asChild variant="outline" className="rounded-full">
          <Link to={`/books/${bookId}`}>Kembali ke detail buku</Link>
        </Button>
      </LoadFailed>
    )
  }
  return (
    <div role="status" className="grid h-full place-items-center">
      <BootHold step={5} />
      <LoaderCircle aria-hidden="true" className="size-8 text-primary motion-safe:animate-spin" />
      <span className="sr-only">Memuat buku…</span>
    </div>
  )
}

/** What the way back is called. Links to the reader name their page with `openedFrom`. */
function backLabel(origin: string, bookId: number): string {
  if (origin === bookPath(bookId)) return 'Kembali ke detail buku'
  return /^\/annotations(?=[/?]|$)/.test(origin) ? 'Kembali ke anotasi' : 'Kembali'
}

function Reader({ userId, bookId, opening }: { userId: number; bookId: number; opening: Opening }) {
  const { progress, askedAt, late, left, local } = opening
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { state, search } = useLocation()
  const [link] = useState(() => readReaderLink(search))
  /** Only looking something up at `link`: the position in the book stays where it is. */
  const visiting = useRef(link !== null)
  /** Where another device read on to while this tab was looking something up. */
  const readOn = useRef<number | null>(null)
  /** Where the document opened, which "Kembali ke hlm. N" leads back to. */
  const openedAt = useRef(progress.page)
  const origin = originOf(state) ?? bookPath(bookId)
  const reader = useRef<PdfReaderHandle>(null)
  // Only for the title: reading does not wait for it.
  const { data: book } = useQuery({
    queryKey: ['books', bookId],
    queryFn: ({ signal }) =>
      unwrap(api.GET('/api/books/{bookId}', { params: { path: { bookId } }, signal })),
  })
  const knownTitle = book?.title ?? opening.title
  const title = knownTitle ?? 'Baca buku'
  usePageTitle(title)
  /** Another device had read on. The document opens where this one was, for the way back there. */
  const isLeft = left !== undefined && left !== progress.page && !link
  /** Where another device was, learned before the document was open. */
  const target = useRef<number | null>(isLeft ? progress.page : null)
  const sync = useProgressSync({
    userId,
    bookId,
    initial: progress,
    askedAt,
    late,
    onMovedElsewhere: (page) => {
      // The page that was asked for wins.
      if (visiting.current) {
        readOn.current = page
        return
      }
      if (reader.current) reader.current.goToPage(page, { offerReturn: true })
      else target.current = page
    },
  })
  const record = useReadingRecord(userId, bookId)
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      <AnnotatedReader
        ref={reader}
        userId={userId}
        bookId={bookId}
        src={`/api/books/${bookId}/file`}
        local={local}
        title={knownTitle}
        initialPage={isLeft ? left : progress.page}
        link={link}
        {...record}
        onLoad={(info) => {
          openedAt.current = info.page
          if (!link) sync.onLoad(info)
          if (target.current !== null)
            reader.current?.goToPage(target.current, { offerReturn: true })
          target.current = null
        }}
        onLinkLeft={() => {
          visiting.current = false
          // Until now reloading opened the link again, and from now on the page where the user is.
          void navigate({ search: '' }, { replace: true, state })
        }}
        onPageChange={(page, pageCount) => {
          const newer = readOn.current
          readOn.current = null
          // Straight back from the link: saving this page would undo what the other device did.
          if (newer !== null && page === openedAt.current)
            return reader.current?.goToPage(newer, { offerReturn: true })
          sync.onPageChange(page, pageCount)
        }}
        onError={(error) => {
          // The file is not loaded through the API client, which would lead to the login page.
          if (error.status === 401)
            void queryClient.invalidateQueries({ queryKey: currentUserQuery.queryKey })
        }}
        toolbarStart={
          <ReaderAction asChild icon={ChevronLeft} label={backLabel(origin, bookId)}>
            {/* Like `BackLink`: to where the user came from, with its filters and position. */}
            <Link
              to={origin}
              onClick={(event) => {
                const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
                if (newTab || !cameFromApp(state)) return
                event.preventDefault()
                void navigate(-1)
              }}
            />
          </ReaderAction>
        }
      />
    </>
  )
}

function BookNotFound() {
  return (
    <StatusMessage
      icon={BookX}
      title="Buku tidak ditemukan"
      description="Buku ini mungkin sudah dihapus atau tidak lagi dibagikan."
    >
      <Button asChild className="rounded-full">
        <Link to={catalogPath}>Kembali ke katalog</Link>
      </Button>
    </StatusMessage>
  )
}
