import { Compass, TriangleAlert } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useRouteError } from 'react-router'
import { errorMessage } from '@/api/errors'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function NotFoundPage() {
  return (
    <StatusMessage
      icon={Compass}
      title="Halaman tidak ditemukan"
      description="Alamat ini salah atau halamannya sudah dipindahkan."
    >
      <Button asChild className="rounded-full">
        <Link to="/">Kembali ke katalog</Link>
      </Button>
    </StatusMessage>
  )
}

/** Error saat render atau saat memuat chunk halaman (mis. tab lama setelah versi baru dirilis). */
export function RouteErrorPage() {
  const error = useRouteError()
  useEffect(() => console.error(error), [error])
  return (
    <main id="main" tabIndex={-1} className="flex min-h-dvh flex-col outline-none">
      <StatusMessage
        icon={TriangleAlert}
        title="Halaman gagal dimuat"
        description={errorMessage(error)}
      >
        <div className="flex flex-wrap justify-center gap-2">
          <Button className="rounded-full" onClick={() => window.location.reload()}>Muat ulang</Button>
          {/* Muat penuh, bukan <Link>: chunk yang dirujuk tab ini mungkin sudah tidak ada. */}
          <Button variant="outline" asChild className="rounded-full">
            <a href="/">Ke katalog</a>
          </Button>
        </div>
      </StatusMessage>
    </main>
  )
}

/** Tampil saat chunk halaman pertama masih diunduh. */
export function InitialLoading() {
  return (
    <SkeletonGroup className="mx-auto max-w-6xl space-y-4 p-4 pt-16">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-72 max-w-full" />
      <Skeleton className="h-48 w-full" />
    </SkeletonGroup>
  )
}
