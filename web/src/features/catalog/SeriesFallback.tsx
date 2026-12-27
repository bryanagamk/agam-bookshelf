import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Skeleton } from '@/components/ui/skeleton'

/** Setinggi isinya nanti, supaya buku di bawahnya tidak bergeser. */
export const SeriesRowSkeleton = () => (
  <SkeletonGroup label="Memuat seri…" className="mt-4">
    <Skeleton className="mb-2 h-5 w-10" />
    <div className="flex gap-2 overflow-hidden">
      {['w-36', 'w-48', 'w-32'].map((width) => (
        <Skeleton key={width} className={`h-11 shrink-0 rounded-full dense:h-9 ${width}`} />
      ))}
    </div>
  </SkeletonGroup>
)

export const SeriesHeaderSkeleton = () => (
  <div aria-hidden className="mt-6 flex min-h-12.5 items-center justify-between gap-4">
    <div>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="mt-2.5 h-4 w-32" />
    </div>
    <Skeleton className="h-11 w-28 rounded-full dense:h-9" />
  </div>
)
