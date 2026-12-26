import { CloudOff } from 'lucide-react'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOnline } from '@/lib/use-online'

/** Satu-satunya penanda offline di kerangka aplikasi. */
export function OfflineBadge() {
  const isOnline = useOnline()
  const isUnverified = useCurrentUser().data?.unverified
  return (
    <div role="status" className="ml-auto">
      {(!isOnline || isUnverified) && (
        <span className="flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3 text-sm font-medium text-secondary-foreground">
          <CloudOff aria-hidden className="size-4 text-muted-foreground" />
          Offline
        </span>
      )}
    </div>
  )
}
