import { useOnline } from '@/lib/use-online'
import { useCurrentUser } from './current-user'

/** Tanpa internet, atau aplikasi dibuka tanpa jawaban server. */
export function useOffline(): boolean {
  const isOnline = useOnline()
  const isUnverified = useCurrentUser().data?.unverified ?? false
  return !isOnline || isUnverified
}
