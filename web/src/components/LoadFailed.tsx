import { CloudAlert, CloudOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { ApiError, errorMessage } from '@/api/errors'
import { StatusMessage } from '@/components/StatusMessage'
import { Button } from '@/components/ui/button'
import { Notice } from '@/features/catalog/Notice'
import { useOnline } from '@/lib/use-online'

/**
 * Pengganti isi yang gagal dimuat. Tanpa internet tidak ada tombol "Coba lagi": isinya dimuat ulang
 * sendiri begitu tersambung (`refetchOnReconnect` di app/query-client.ts).
 */
export function LoadFailed({
  title,
  error,
  isFetching,
  onRetry,
  page = false,
  children,
}: {
  title: string
  error: unknown
  isFetching: boolean
  onRetry: () => void
  /** Mengganti seluruh halaman, termasuk judulnya. */
  page?: boolean
  /** Tindakan lain, mis. kembali. */
  children?: ReactNode
}) {
  const isOnline = useOnline()
  const isOffline = !isOnline && error instanceof ApiError && error.code === 'network_error'
  const Frame = page ? StatusMessage : Notice
  const actions = (
    <div className="flex flex-wrap justify-center gap-2">
      {!isOffline && (
        <Button className="rounded-full" loading={isFetching} onClick={onRetry}>
          Coba lagi
        </Button>
      )}
      {children}
    </div>
  )
  return isOffline ? (
    <Frame
      icon={CloudOff}
      title="Butuh internet"
      description="Anda sedang offline. Isinya dimuat sendiri begitu tersambung lagi."
    >
      {children && actions}
    </Frame>
  ) : (
    <Frame icon={CloudAlert} title={title} description={errorMessage(error)}>
      {actions}
    </Frame>
  )
}
