import { UserRound } from 'lucide-react'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { useCurrentUser } from '@/features/auth/current-user'
import { ROLE_NAMES } from '@/features/auth/roles'
import { initials } from '@/lib/initials'

export function UserAvatar({ className }: { className?: string }) {
  const { data: user } = useCurrentUser()
  return (
    <Avatar className={className}>
      <AvatarFallback>
        {user ? initials(user.display_name) : <UserRound aria-hidden className="size-4" />}
      </AvatarFallback>
    </Avatar>
  )
}

export function UserSummary() {
  const { data: user } = useCurrentUser()
  return (
    <span className="grid min-w-0 flex-1 leading-tight">
      <span className="truncate font-semibold text-sidebar-accent-foreground">
        {user?.display_name ?? 'Akun'}
      </span>
      {user && <span className="truncate text-xs">{ROLE_NAMES[user.role]}</span>}
    </span>
  )
}
