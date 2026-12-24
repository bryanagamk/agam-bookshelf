import { Compass, TriangleAlert } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useRouteError } from 'react-router'
import { errorMessage } from '@/api/errors'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { focusMain } from '@/lib/focus-main'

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

/** Pesan tiap browser saat `import()` gagal, dan pesan Vite untuk CSS-nya. */
const CHUNK_FAILED =
  /dynamically imported module|module script failed|JavaScript MIME type|preload CSS/i

function describe(error: unknown): string {
  if (error instanceof Error && CHUNK_FAILED.test(error.message))
    return 'Koneksi internet terputus, atau aplikasi baru saja diperbarui. Muat ulang halaman ini.'
  return errorMessage(error)
}

/** Error saat render atau saat memuat chunk halaman (mis. tab lama setelah versi baru dirilis). */
export function PageError() {
  const error = useRouteError()
  useEffect(() => console.error(error), [error])
  useEffect(() => {
    // Yang tadi mendapat fokus sudah hilang bersama halamannya.
    if (document.activeElement === document.body) focusMain()
  }, [])
  return (
    <StatusMessage
      icon={TriangleAlert}
      title="Halaman gagal dimuat"
      description={describe(error)}
    >
      <div className="flex flex-wrap justify-center gap-2">
        <Button className="rounded-full" onClick={() => window.location.reload()}>
          Muat ulang
        </Button>
        {/* Muat penuh, bukan <Link>: chunk yang dirujuk tab ini mungkin sudah tidak ada. */}
        <Button variant="outline" asChild className="rounded-full">
          <a href="/">Ke katalog</a>
        </Button>
      </div>
    </StatusMessage>
  )
}

/** Untuk halaman tanpa kerangka (login, reader), atau bila kerangkanya sendiri yang gagal. */
export function RouteErrorPage() {
  return (
    <main id="main" tabIndex={-1} className="flex min-h-dvh flex-col outline-none">
      <PageError />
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
