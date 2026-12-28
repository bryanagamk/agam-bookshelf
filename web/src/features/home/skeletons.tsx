import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Skeleton } from '@/components/ui/skeleton'
import { Top } from './parts'

/** Berukuran sama dengan isinya, lihat HomePage.tsx. Diumumkan sekali oleh halamannya. */
export const HeroSkeleton = () => (
  <div className="mt-10 first:mt-0 md:mt-14">
    <Skeleton className="mb-4 h-7 w-52" />
    <div className="flex gap-5 md:gap-7">
      <Skeleton className="aspect-2/3 w-28 shrink-0 rounded-md md:w-44" />
      <div className="flex flex-1 flex-col">
        <Skeleton className="h-6 w-4/5 max-w-80" />
        <Skeleton className="mt-2.5 h-4 w-2/5 max-w-40" />
        <Skeleton className="mt-auto h-1 w-full max-w-72" />
        <Skeleton className="mt-9 h-11 w-full rounded-full md:w-36" />
      </div>
    </div>
  </div>
)

export const TodaySkeleton = () => <Skeleton className="h-71 rounded-2xl" />

export const RowSkeleton = () => (
  <div className="mt-10 md:mt-14">
    <Skeleton className="mb-4 h-7 w-40" />
    <div className="flex items-center gap-4 md:max-w-[calc(50%-1.25rem)]">
      <Skeleton className="aspect-2/3 w-16 shrink-0 rounded-sm" />
      <div className="flex-1">
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="mt-2.5 h-3 w-3/5" />
      </div>
      <Skeleton className="h-11 w-20 rounded-full dense:h-9" />
    </div>
  </div>
)

export const GridSkeleton = ({ kind }: { kind: 'series' | 'books' }) => {
  const isSeries = kind === 'series'
  return (
    <div className="mt-10 md:mt-14">
      <Skeleton className="mb-4 h-7 w-44" />
      <div
        className={
          isSeries
            ? 'flex gap-6 overflow-hidden md:grid md:grid-cols-3 md:gap-8 xl:grid-cols-4'
            : 'flex gap-5 overflow-hidden md:grid md:grid-cols-6 md:gap-7'
        }
      >
        {Array.from({ length: isSeries ? 3 : 6 }, (_, index) => (
          <div key={index} className={isSeries ? 'w-40 shrink-0' : 'w-28 shrink-0 md:w-auto'}>
            <Skeleton className={isSeries ? 'h-36 w-32 rounded-md' : 'aspect-2/3 rounded-md'} />
            <Skeleton className="mt-3 h-4 w-4/5" />
            <Skeleton className="mt-2 h-3 w-1/2" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Sebelum halamannya sendiri siap. */
export const HomeSkeleton = () => (
  <SkeletonGroup label="Memuat beranda…">
    <Top lead={<HeroSkeleton />} today={<TodaySkeleton />} />
    <GridSkeleton kind="books" />
  </SkeletonGroup>
)
