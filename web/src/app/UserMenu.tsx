import { LogOut, Monitor, Moon, Settings2, Sun, UserRound } from 'lucide-react'
import { lazy, Suspense, type ComponentProps, type ReactElement } from 'react'
import { Link } from 'react-router'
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

const LogoutQuestion = lazy(async () => ({
  default: (await import('./LogoutQuestion')).LogoutQuestion,
}))

const THEMES: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Terang', icon: Sun },
  { value: 'dark', label: 'Gelap', icon: Moon },
  { value: 'system', label: 'Ikuti sistem', icon: Monitor },
]

/** Menu akun: profil, tema, dan keluar; untuk admin di ponsel juga halaman kelola. */
export function UserMenu({
  children,
  defaultOpen,
  ...content
}: { children: ReactElement; defaultOpen?: boolean } & Pick<
  ComponentProps<typeof DropdownMenuContent>,
  'side' | 'align'
>) {
  const { data: user } = useCurrentUser()
  const theme = useThemePreference()
  const logout = useLogout()
  return (
    <>
      <DropdownMenu defaultOpen={defaultOpen}>
        <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
        <DropdownMenuContent className="w-60" {...content}>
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
          {/* Di layar lebar semuanya sudah ada di sidebar. */}
          {user?.role === 'admin' && (
            <DropdownMenuItem asChild className="md:hidden">
              <Link to="/admin">
                <Settings2 aria-hidden />
                Kelola
              </Link>
            </DropdownMenuItem>
          )}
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
      {logout.wasAsked && (
        <Suspense>
          <LogoutQuestion losses={logout.losses} onAnswer={logout.answer} />
        </Suspense>
      )}
    </>
  )
}
