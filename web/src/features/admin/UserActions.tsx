import { KeyRound, Pencil, Trash2 } from 'lucide-react'
import type { ReactElement } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { User } from '@/features/auth/current-user'
import type { UserAction } from './UserDialog'

export function UserActions({
  user,
  isMe,
  onAction,
  defaultOpen,
  children,
}: {
  user: User
  isMe: boolean
  onAction: (type: UserAction, user: User) => void
  defaultOpen?: boolean
  children: ReactElement
}) {
  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={() => onAction('edit', user)}>
          <Pencil aria-hidden />
          Ubah nama atau peran
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction('reset', user)}>
          <KeyRound aria-hidden />
          Atur ulang kata sandi
        </DropdownMenuItem>
        {!isMe && (
          <DropdownMenuItem variant="destructive" onSelect={() => onAction('delete', user)}>
            <Trash2 aria-hidden />
            Hapus pengguna…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
