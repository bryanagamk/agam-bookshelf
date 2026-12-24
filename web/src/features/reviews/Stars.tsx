import { Star } from 'lucide-react'
import { useId, useState } from 'react'
import { FieldError } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { formatRating } from './format'

const RATINGS = [1, 2, 3, 4, 5]
const MEANING = ['', 'Buruk', 'Kurang', 'Cukup', 'Bagus', 'Bagus sekali']

function Row({ className }: { className: string }) {
  return (
    <span className={cn('flex w-max', className)}>
      {RATINGS.map((rating) => (
        <Star key={rating} aria-hidden className="size-[1em] shrink-0 fill-current" />
      ))}
    </span>
  )
}

/** Hanya menampilkan; pecahan mengisi sebagian bintang. Ukurannya mengikuti huruf. */
export function Stars({ value, className }: { value: number; className?: string }) {
  return (
    <span
      role="img"
      aria-label={`${formatRating(value)} dari 5 bintang`}
      className={cn('relative inline-block align-middle', className)}
    >
      <Row className="text-track" />
      <span
        className="absolute inset-y-0 left-0 overflow-hidden"
        style={{ width: `${(value / 5) * 100}%` }}
      >
        <Row className="text-primary" />
      </span>
    </span>
  )
}

/** Radio bawaan browser, jadi panah, Tab, dan pembaca layar bekerja sendiri. `0` = belum dipilih. */
export function StarInput({
  value,
  onChange,
  error,
}: {
  value: number
  onChange: (rating: number) => void
  error?: string
}) {
  const id = useId()
  const [hovered, setHovered] = useState(0)
  const shown = hovered || value
  return (
    <fieldset aria-describedby={error && `${id}-error`} className="min-w-0">
      <legend className="text-sm font-medium">Rating Anda</legend>
      <div className="mt-1 flex flex-wrap items-center gap-x-3">
        <div className="-ml-2 flex" onPointerLeave={() => setHovered(0)}>
          {RATINGS.map((rating) => (
            <label
              key={rating}
              // Sentuhan tidak punya hover; warnanya akan tertinggal.
              onPointerEnter={(event) => event.pointerType === 'mouse' && setHovered(rating)}
              className="relative flex size-11 cursor-pointer items-center justify-center rounded-lg has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring"
            >
              <input
                type="radio"
                name={`${id}-rating`}
                value={rating}
                checked={value === rating}
                aria-label={`${rating} bintang, ${MEANING[rating]!.toLowerCase()}`}
                aria-invalid={error ? true : undefined}
                onChange={() => onChange(rating)}
                className="sr-only"
              />
              <Star
                aria-hidden
                className={cn('size-7', rating <= shown ? 'fill-current text-primary' : 'text-input')}
              />
            </label>
          ))}
        </div>
        <span aria-hidden className="text-sm text-muted-foreground">
          {MEANING[shown]}
        </span>
      </div>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </fieldset>
  )
}
