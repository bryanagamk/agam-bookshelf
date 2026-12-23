import { CloudAlert, ShieldAlert } from 'lucide-react'
import { Link, Outlet } from 'react-router'
import { ApiError, errorMessage } from '@/api/errors'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useCurrentUser } from './current-user'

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
    <StatusMessage
      icon={CloudAlert}
      title="Akun gagal dimuat"
      description={errorMessage(error)}
    >
      <Button className="rounded-full" loading={isFetching} onClick={() => void refetch()}>
        Coba lagi
      </Button>
    </StatusMessage>
  ) : (
    <SkeletonGroup className="space-y-4">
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
    <StatusMessage
      icon={ShieldAlert}
      title="Khusus admin"
      description="Halaman ini hanya bisa dibuka oleh admin perpustakaan."
    >
      <Button asChild className="rounded-full">
        <Link to="/">Kembali ke katalog</Link>
      </Button>
    </StatusMessage>
  )
}
