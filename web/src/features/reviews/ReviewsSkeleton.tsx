import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Skeleton } from '@/components/ui/skeleton'

export function ReviewsSkeleton() {
  return (
    <SkeletonGroup label="Memuat ulasan…" className="contents">
      <div>
        <Skeleton className="h-10 w-40" />
        <Skeleton className="mt-4 h-24 w-full max-w-64" />
      </div>
      <Skeleton className="h-64 w-full rounded-2xl" />
    </SkeletonGroup>
  )
}
