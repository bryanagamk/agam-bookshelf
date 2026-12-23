import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookX, ChevronLeft, CloudAlert, LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { api, unwrap } from '@/api/client'
import { ApiError, errorMessage } from '@/api/errors'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { AnnotatedReader } from '@/features/annotations/AnnotatedReader'
import { readReaderLink } from '@/features/annotations/reader-link'
import { currentUserQuery, useCurrentUser } from '@/features/auth/current-user'
import { cameFromApp } from '@/lib/came-from-app'
import { usePageTitle } from '@/lib/use-page-title'
import type { PdfReaderHandle } from './DocumentView'
import type { Progress } from './progress/progressSync'
import { useProgressSync, useStoredProgress } from './progress/useProgressSync'
import { ReaderAction } from './ReaderAction'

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
  const { data: progress, error, isFetching, refetch } = useStoredProgress(userId, bookId)
  if (progress) return <Reader userId={userId} bookId={bookId} progress={progress} />
  if (error instanceof ApiError && error.status === 404) return <BookNotFound />
  if (error) {
    // Opening at page 1 instead would overwrite the position that could not be loaded.
    return (
      <StatusMessage
        icon={CloudAlert}
        title="Posisi baca gagal dimuat"
        description={errorMessage(error)}
      >
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="rounded-full" loading={isFetching} onClick={() => void refetch()}>
            Coba lagi
          </Button>
          <Button asChild variant="outline" className="rounded-full">
            <Link to={`/books/${bookId}`}>Kembali ke detail buku</Link>
          </Button>
        </div>
      </StatusMessage>
    )
  }
  return (
    <div role="status" className="grid h-full place-items-center">
      <LoaderCircle aria-hidden="true" className="size-8 text-primary motion-safe:animate-spin" />
      <span className="sr-only">Memuat buku…</span>
    </div>
  )
}

function Reader({ userId, bookId, progress }: { userId: number; bookId: number; progress: Progress }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { state, search } = useLocation()
  const [link] = useState(() => readReaderLink(search))
  /** Only looking something up at `link`: the position in the book stays where it is. */
  const visiting = useRef(link !== null)
  const reader = useRef<PdfReaderHandle>(null)
  // Only for the title: reading does not wait for it.
  const { data: book } = useQuery({
    queryKey: ['books', bookId],
    queryFn: ({ signal }) =>
      unwrap(api.GET('/api/books/{bookId}', { params: { path: { bookId } }, signal })),
  })
  const title = book?.title ?? 'Baca buku'
  usePageTitle(title)
  /** Where another device was, learned before the document was open. */
  const target = useRef<number | null>(null)
  const sync = useProgressSync({
    userId,
    bookId,
    initial: progress,
    onMovedElsewhere: (page) => {
      // The page that was asked for wins.
      if (visiting.current) return
      if (reader.current) reader.current.goToPage(page, { offerReturn: true })
      else target.current = page
    },
  })
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      <AnnotatedReader
        ref={reader}
        userId={userId}
        bookId={bookId}
        src={`/api/books/${bookId}/file`}
        title={book?.title}
        initialPage={progress.page}
        link={link}
        onLoad={(info) => {
          if (!link) sync.onLoad(info)
          if (target.current !== null) reader.current?.goToPage(target.current)
          target.current = null
        }}
        onLinkLeft={() => {
          visiting.current = false
          // Until now reloading opened the link again, and from now on the page where the user is.
          void navigate({ search: '' }, { replace: true, state })
        }}
        onPageChange={sync.onPageChange}
        onError={(error) => {
          // The file is not loaded through the API client, which would lead to the login page.
          if (error.status === 401)
            void queryClient.invalidateQueries({ queryKey: currentUserQuery.queryKey })
        }}
        toolbarStart={
          <ReaderAction asChild icon={ChevronLeft} label="Kembali ke detail buku">
            {/* Like `BackLink`: to where the user came from, with its filters and position. */}
            <Link
              to={`/books/${bookId}`}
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
      description="Buku ini mungkin sudah dihapus."
    >
      <Button asChild className="rounded-full">
        <Link to="/">Kembali ke katalog</Link>
      </Button>
    </StatusMessage>
  )
}
