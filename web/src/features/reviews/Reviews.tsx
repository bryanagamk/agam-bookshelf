import { useInfiniteQuery } from '@tanstack/react-query'
import { Pencil, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import type { User } from '@/features/auth/current-user'
import { useDraft } from './drafts'
import { formatCount, formatRating } from './format'
import { reviewsQuery, useDeleteReview, type Review, type ReviewSummary } from './queries'
import { ReviewForm } from './ReviewForm'
import { ReviewItem } from './ReviewItem'
import { ReviewsSkeleton } from './ReviewsSkeleton'
import { Stars } from './Stars'

const EMPTY = { rating: 0, comment: '' }

export default function Reviews({ bookId, user }: { bookId: number; user: User }) {
  const { data, error, isFetching, refetch, ...list } = useInfiniteQuery(reviewsQuery(bookId))
  const [deleting, setDeleting] = useState<Review | null>(null)
  const [isAsking, setIsAsking] = useState(false)
  const deleteReview = useDeleteReview(bookId)
  const isAdmin = user.role === 'admin'

  if (!data) {
    if (!error) return <ReviewsSkeleton />
    return (
      <div className="md:col-start-2">
        <p role="alert">Ulasan gagal dimuat. {errorMessage(error)}</p>
        <Button
          variant="secondary"
          className="mt-3 rounded-full"
          loading={isFetching}
          onClick={() => void refetch()}
        >
          Coba lagi
        </Button>
      </div>
    )
  }

  const { summary, mine } = data.pages[0]!
  const reviews = data.pages.flatMap(({ items }) => items)
  // Ulasan sendiri tampil di atas daftarnya.
  const others = isAdmin ? reviews : reviews.filter(({ owner }) => owner.id !== user.id)
  function ask(review: Review) {
    setDeleting(review)
    setIsAsking(true)
  }
  return (
    <>
      <Summary summary={summary} />
      <div className="grid min-w-0 content-start gap-6">
        {!isAdmin && (
          <OwnReview
            key={user.id}
            bookId={bookId}
            userId={user.id}
            mine={mine}
            onDelete={ask}
          />
        )}
        {others.length > 0 ? (
          <ul aria-label="Daftar ulasan" className="divide-y">
            {others.map((review) => (
              <li key={review.id} className="py-5 first:pt-0 last:pb-0">
                <ReviewItem
                  review={review}
                  actions={
                    isAdmin && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="-my-1.5 text-muted-foreground"
                        aria-label={`Hapus ulasan ${review.owner.display_name}`}
                        title="Hapus ulasan"
                        onClick={() => ask(review)}
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    )
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          !list.hasNextPage && (
            <p className="text-sm text-muted-foreground">
              {isAdmin
                ? 'Belum ada yang mengulas buku ini.'
                : mine
                  ? 'Belum ada ulasan dari pembaca lain.'
                  : 'Jadilah yang pertama mengulas buku ini.'}
            </p>
          )
        )}
        {list.hasNextPage && (
          <div>
            {list.isFetchNextPageError && (
              <p role="alert" className="mb-2 text-sm">
                Ulasan berikutnya gagal dimuat. {errorMessage(error)}
              </p>
            )}
            <Button
              variant="secondary"
              className="rounded-full"
              loading={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              {list.isFetchNextPageError ? 'Coba lagi' : 'Muat ulasan lainnya'}
            </Button>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={isAsking}
        onClose={() => setIsAsking(false)}
        destructive
        title={
          deleting?.owner.id === user.id
            ? 'Hapus ulasan Anda?'
            : `Hapus ulasan ${deleting?.owner.display_name ?? ''}?`
        }
        description="Rating dan komentarnya hilang untuk semua orang dan tidak bisa dikembalikan."
        confirmLabel="Hapus ulasan"
        onConfirm={async () => {
          if (!deleting) return
          await deleteReview(deleting.id)
          toast.success('Ulasan dihapus')
        }}
      />
    </>
  )
}

function Summary({ summary }: { summary: ReviewSummary }) {
  if (summary.average === null)
    return <p className="text-sm text-muted-foreground">Belum ada rating.</p>
  return (
    <div className="flex flex-wrap items-center gap-x-8 gap-y-4 md:block">
      <div>
        <p className="flex items-center gap-3">
          <span aria-hidden className="text-4xl font-bold tracking-tight">
            {formatRating(summary.average)}
          </span>
          <Stars value={summary.average} className="text-xl" />
        </p>
        <p className="mt-1 text-sm text-muted-foreground">{formatCount(summary.count)} ulasan</p>
      </div>
      <ul aria-label="Sebaran rating" className="min-w-48 flex-1 text-sm md:mt-4">
        {summary.rating_counts
          .map((n, index) => (
            <li key={index} className="flex items-center gap-2 py-0.5">
              <span className="sr-only">
                {index + 1} bintang: {formatCount(n)} ulasan
              </span>
              <span aria-hidden className="w-2 tabular-nums">
                {index + 1}
              </span>
              <span aria-hidden className="h-2 flex-1 overflow-hidden rounded-full bg-track">
                <span
                  className="block h-full rounded-full bg-primary"
                  style={{ width: `${(n / summary.count) * 100}%` }}
                />
              </span>
              <span aria-hidden className="min-w-6 text-right text-muted-foreground tabular-nums">
                {formatCount(n)}
              </span>
            </li>
          ))
          .reverse()}
      </ul>
    </div>
  )
}

/** Formulir selama belum ada ulasan atau sedang diubah, selain itu ulasannya. */
function OwnReview({
  bookId,
  userId,
  mine,
  onDelete,
}: {
  bookId: number
  userId: number
  mine: Review | null
  onDelete: (review: Review) => void
}) {
  const [draft, setDraft] = useDraft(userId, bookId, mine)
  const box = useRef<HTMLDivElement>(null)
  /** Tombol yang ditekan hilang; fokusnya pindah ke penggantinya. */
  function close() {
    setDraft(null)
    box.current?.focus({ preventScroll: true })
  }
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="min-w-0 rounded-2xl border bg-card p-4 outline-none md:p-5"
    >
      {/* Ketikan tetap tampil, juga bila ulasannya sementara itu dikirim dari tab lain. */}
      {!mine || draft ? (
        <ReviewForm
          bookId={bookId}
          draft={draft ?? EMPTY}
          isNew={!mine}
          onChange={setDraft}
          onCancel={close}
          onSaved={() => {
            close()
            toast.success('Ulasan disimpan')
          }}
        />
      ) : (
        <>
          <ReviewItem review={mine} name="Ulasan Anda" />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              className="rounded-full"
              aria-label="Ubah ulasan"
              onClick={() => {
                setDraft({ rating: mine.rating, comment: mine.comment })
                box.current?.focus({ preventScroll: true })
              }}
            >
              <Pencil aria-hidden />
              Ubah
            </Button>
            <Button
              variant="ghost"
              className="rounded-full text-destructive hover:text-destructive"
              aria-label="Hapus ulasan"
              onClick={() => onDelete(mine)}
            >
              <Trash2 aria-hidden />
              Hapus
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
