import { LogOut, Monitor, Moon, Sun, UserRound } from 'lucide-react'
import type { ComponentProps, ReactElement } from 'react'
import { Link } from 'react-router'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useCurrentUser } from '@/features/auth/current-user'
import { useLogout } from '@/features/auth/use-logout'
import { setThemePreference, useThemePreference, type ThemePreference } from './theme'

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Terang', icon: Sun },
  { value: 'dark', label: 'Gelap', icon: Moon },
  { value: 'system', label: 'Ikuti sistem', icon: Monitor },
]

const ROLES = { admin: 'Admin', reader: 'Pembaca' }

/** Menu akun: profil, tema, dan keluar. */
export function UserMenu({
  children,
  ...content
}: { children: ReactElement } & Pick<
  ComponentProps<typeof DropdownMenuContent>,
  'side' | 'align'
>) {
  const { data: user } = useCurrentUser()
  const theme = useThemePreference()
  const logout = useLogout()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent className="w-60" collisionPadding={8} {...content}>
        {user && (
          <>
            <DropdownMenuLabel className="font-normal">
              <span className="block truncate font-semibold">{user.display_name}</span>
              <span className="block truncate text-xs text-muted-foreground">{user.email}</span>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem asChild>
          <Link to="/profile">
            <UserRound aria-hidden />
            Profil
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel id="menu-tema" className="text-xs text-muted-foreground">
          Tema
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          aria-labelledby="menu-tema"
          value={theme}
          onValueChange={(value) => setThemePreference(value as ThemePreference)}
        >
          {THEMES.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem
              key={value}
              value={value}
              // Menu tetap terbuka supaya hasilnya bisa langsung dibandingkan.
              onSelect={(event) => event.preventDefault()}
            >
              <Icon aria-hidden className="text-muted-foreground" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={logout.isPending} onSelect={() => logout.mutate()}>
          <LogOut aria-hidden />
          Keluar
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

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
      {user && <span className="truncate text-xs">{ROLES[user.role]}</span>}
    </span>
  )
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/)
  const letters = words.length > 1 ? [words[0], words.at(-1)] : [words[0]]
  return letters.map((word) => word?.charAt(0).toUpperCase()).join('')
}
