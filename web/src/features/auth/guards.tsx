import { ShieldAlert } from 'lucide-react'
import { Link, Outlet } from 'react-router'
import { ApiError } from '@/api/errors'
import { BootHold } from '@/app/boot'
import { LoadFailed } from '@/components/LoadFailed'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { catalogPath } from '@/features/catalog/catalog-path'
import { useCurrentUser } from './current-user'
import { canUpload } from './roles'

/**
 * Menahan halaman sampai user diketahui. Pengalihan ke login sendiri dikerjakan `connectSession`,
 * yang juga berlaku untuk 401 dari request lain.
 */
export function RequireUser({ fullScreen = false }: { fullScreen?: boolean }) {
  const { data: user, error, isFetching, refetch } = useCurrentUser()
  // Berganti user memasang ulang halamannya: isian dan data yang tampil milik user sebelumnya.
  if (user) return <Outlet key={user.id} />

  const failed = error && !(error instanceof ApiError && error.code === 'unauthorized')
  const content = failed ? (
    <LoadFailed
      page
      title="Akun gagal dimuat"
      error={error}
      isFetching={isFetching}
      onRetry={() => void refetch()}
    />
  ) : (
    <SkeletonGroup className="space-y-4">
      <BootHold step={5} />
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-72 max-w-full" />
      <Skeleton className="h-48 w-full" />
    </SkeletonGroup>
  )
  if (!fullScreen) return content
  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-6xl p-4 pt-16 outline-none">
      {content}
    </main>
  )
}

/** Pasang di dalam `RequireUser`. Server tetap menolak dengan 403; ini hanya penjelasannya. */
export function RequireAdmin() {
  const { data: user } = useCurrentUser()
  if (user?.role === 'admin') return <Outlet />
  return (
    <Refused
      title="Khusus admin"
      description="Halaman ini hanya bisa dibuka oleh admin perpustakaan."
    />
  )
}

/** Seperti `RequireAdmin`, untuk halaman yang juga dipakai kontributor. */
export function RequireUploader() {
  const { data: user } = useCurrentUser()
  if (canUpload(user)) return <Outlet />
  return (
    <Refused
      title="Khusus admin dan kontributor"
      description="Minta admin perpustakaan menjadikan Anda kontributor bila ingin menambah buku."
    />
  )
}

function Refused({ title, description }: { title: string; description: string }) {
  return (
    <StatusMessage icon={ShieldAlert} title={title} description={description}>
      <Button asChild className="rounded-full">
        <Link to={catalogPath}>Kembali ke katalog</Link>
      </Button>
    </StatusMessage>
  )
}
