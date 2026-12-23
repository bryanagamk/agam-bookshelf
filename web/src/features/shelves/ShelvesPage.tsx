import { useQuery } from '@tanstack/react-query'
import { ChevronRight, CloudAlert, Plus, SquareLibrary } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { errorMessage } from '@/api/errors'
import { PageHeader } from '@/components/PageHeader'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Notice } from '@/features/catalog/Notice'
import { fromApp } from '@/lib/came-from-app'
import { shelfPath, shelvesQuery, type Shelf } from './queries'

const ShelfDialog = lazy(() => import('./ShelfDialog'))

export function Component() {
  const { data: shelves, error, isFetching, refetch } = useQuery(shelvesQuery)
  const navigate = useNavigate()
  const [creating, setCreating] = useState<boolean | null>(null)
  const own = shelves?.filter((shelf) => shelf.is_owner) ?? []
  const others = shelves?.filter((shelf) => !shelf.is_owner) ?? []
  const createButton = (
    <Button className="rounded-full" onClick={() => setCreating(true)}>
      <Plus aria-hidden />
      Rak baru
    </Button>
  )

  return (
    <>
      <PageHeader title="Rak" actions={own.length > 0 && createButton} />
      {shelves ? (
        <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-10">
          {own.length > 0 ? (
            <ShelfList label="Rak saya" shelves={own} />
          ) : (
            <Notice
              icon={SquareLibrary}
              title="Belum ada rak"
              description="Kelompokkan buku sesuka Anda, misalnya “Bacaan malam” atau “Untuk Kakak”."
            >
              {createButton}
            </Notice>
          )}
          {others.length > 0 && <ShelfList label="Dari pembaca lain" shelves={others} />}
        </div>
      ) : error ? (
        <Notice icon={CloudAlert} title="Rak gagal dimuat" description={errorMessage(error)}>
          <Button className="rounded-full" loading={isFetching} onClick={() => void refetch()}>
            Coba lagi
          </Button>
        </Notice>
      ) : (
        <SkeletonGroup label="Memuat rak…" className="max-w-3xl divide-y">
          {[0, 1, 2].map((index) => (
            <div key={index} className="py-4">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="mt-2 h-3 w-24" />
            </div>
          ))}
        </SkeletonGroup>
      )}
      {creating !== null && (
        <Suspense>
          <ShelfDialog
            open={creating}
            onClose={() => setCreating(false)}
            onCreated={(shelf) => void navigate(shelfPath(shelf.id), { state: fromApp })}
          />
        </Suspense>
      )}
    </>
  )
}

function ShelfList({ label, shelves }: { label: string; shelves: Shelf[] }) {
  return (
    <section aria-label={label}>
      <h2 className="mb-1 text-sm font-semibold text-muted-foreground">{label}</h2>
      <ul className="divide-y">
        {shelves.map((shelf) => (
          <li key={shelf.id}>
            <Link
              to={shelfPath(shelf.id)}
              state={fromApp}
              className="group flex min-h-16 items-center gap-4 rounded-md py-3"
            >
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 font-semibold break-words group-hover:underline">
                  {shelf.name}
                </span>
                <span className="block text-sm break-words text-muted-foreground">
                  {[
                    `${shelf.book_count} buku`,
                    shelf.is_owner ? shelf.is_public && 'Publik' : shelf.owner.display_name,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
