import { CloudOff } from 'lucide-react'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { usePendingChanges } from '@/lib/pending'

/** Satu-satunya penanda offline di kerangka aplikasi. */
export function OfflineBadge() {
  const isOffline = useOffline()
  const pending = usePendingChanges(useCurrentUser().data?.id)
  return (
    <div role="status" className="ml-auto">
      {isOffline && (
        <span className="flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3 text-sm font-medium whitespace-nowrap text-secondary-foreground">
          <CloudOff aria-hidden className="size-4 text-muted-foreground" />
          Offline
          {pending > 0 && (
            <span data-pending className="font-normal text-muted-foreground">{pending} belum terkirim</span>
          )}
        </span>
      )}
    </div>
  )
}
