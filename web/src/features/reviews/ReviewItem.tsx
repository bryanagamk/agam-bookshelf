import { useId, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/features/admin/format-date'
import { cn } from '@/lib/utils'
import type { Review } from './queries'
import { Stars } from './Stars'

export function ReviewItem({
  review,
  name = review.owner.display_name,
  actions,
}: {
  review: Review
  name?: string
  actions?: ReactNode
}) {
  return (
    <>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium wrap-anywhere">{name}</h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            <Stars value={review.rating} className="text-base" />
            <span>
              <time dateTime={review.created_at}>{formatDate(review.created_at)}</time>
              {review.updated_at !== review.created_at && ' · diubah'}
            </span>
          </p>
        </div>
        {actions}
      </div>
      {review.comment && <Comment text={review.comment} />}
    </>
  )
}

/** Kira-kira lebih dari enam baris di layar lebar. */
const isLong = (text: string) => text.length > 600 || text.split('\n').length > 6

/** Selalu teks biasa: isinya ditulis user lain. */
function Comment({ text }: { text: string }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <>
      <p
        id={id}
        dir="auto"
        className={cn(
          'mt-2 max-w-prose leading-relaxed wrap-anywhere whitespace-pre-line',
          isLong(text) && !open && 'line-clamp-6',
        )}
      >
        {text}
      </p>
      {isLong(text) && (
        <Button
          variant="link"
          className="px-0 dense:px-0"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Lebih sedikit' : 'Selengkapnya'}
        </Button>
      )}
    </>
  )
}
