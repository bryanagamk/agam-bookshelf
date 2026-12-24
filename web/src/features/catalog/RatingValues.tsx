import { Stars } from '@/features/reviews/Stars'
import { cn } from '@/lib/utils'
import { RATINGS } from './catalog-params'

/** Satu batas untuk rata-rata ulasan. Memilih yang sudah aktif melepasnya. */
export function RatingValues({
  selected,
  onSelect,
  className,
}: {
  selected?: number
  onSelect: (rating: number | undefined) => void
  className?: string
}) {
  return (
    <ul aria-label="Rating" className={cn('-mx-2', className)}>
      {RATINGS.map((rating) => (
        <li key={rating}>
          <button
            type="button"
            aria-label={`${rating} bintang ke atas`}
            aria-pressed={rating === selected}
            onClick={() => onSelect(rating === selected ? undefined : rating)}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm -outline-offset-2 hover:bg-accent aria-pressed:bg-primary-soft aria-pressed:font-semibold aria-pressed:text-primary dense:min-h-9"
          >
            <Stars value={rating} className="text-lg" />
            ke atas
          </button>
        </li>
      ))}
    </ul>
  )
}
