import { useEffect } from 'react'
import { Link, useRouteError } from 'react-router'
import { errorMessage } from '@/api/errors'
import { Button } from '@/components/Button'
import { buttonClass } from '@/components/button-styles'
import { PageHeader } from '@/components/PageHeader'
import { Skeleton, SkeletonGroup } from '@/components/Skeleton'

export function NotFoundPage() {
  return (
    <>
      <PageHeader
        title="Halaman tidak ditemukan"
        description="Alamat ini salah atau halamannya sudah dipindahkan."
      />
      <Link to="/" className={buttonClass()}>
        Kembali ke katalog
      </Link>
    </>
  )
}

/** Error saat render atau saat memuat chunk halaman (mis. tab lama setelah versi baru dirilis). */
export function RouteErrorPage() {
  const error = useRouteError()
  useEffect(() => console.error(error), [error])
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-lg p-4 pt-16 outline-none">
      <PageHeader title="Halaman gagal dimuat" description={errorMessage(error)} />
      <Button onClick={() => window.location.reload()}>Muat ulang</Button>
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
