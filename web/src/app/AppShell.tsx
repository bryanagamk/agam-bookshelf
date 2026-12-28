import { ChevronsUpDown } from 'lucide-react'
import { Link, Outlet, useLocation } from 'react-router'
import { deferMenu } from '@/components/deferred'
import { Button } from '@/components/ui/button'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar'
import { useCurrentUser } from '@/features/auth/current-user'
import { PasswordSuggestion } from '@/features/auth/PasswordSuggestion'
import { canUpload } from '@/features/auth/roles'
import { SidebarShelves } from '@/features/shelves/SidebarShelves'
import { cn } from '@/lib/utils'
import { adminNav, bottomNav, contributorNav, mainNav, type NavItem } from './nav'
import { OfflineBadge } from './OfflineBadge'
import { useSidebarState } from './sidebar-state'
import { UserAvatar, UserSummary } from './UserSummary'

const UserMenu = deferMenu(async () => (await import('./UserMenu')).UserMenu, {
  className: 'w-60',
  align: 'end',
})

/**
 * Kerangka semua halaman kecuali login dan reader. Mulai 768px: sidebar inset (konten di panel
 * membulat di atas latar sidebar). Di bawahnya: header ringkas dan bottom-nav.
 */
export function AppShell() {
  const { data: user } = useCurrentUser()
  const manageNav = user?.role === 'admin' ? adminNav : canUpload(user) ? contributorNav : null
  const [open, setOpen] = useSidebarState()
  return (
    <SidebarProvider
      open={open}
      onOpenChange={setOpen}
      className="pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] max-md:flex-col"
    >
      {/* Ponsel yang dimiringkan: jangan di bawah kamera atau garis beranda. */}
      <Sidebar
        variant="inset"
        collapsible="icon"
        className="left-[env(safe-area-inset-left)] pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        <SidebarHeader>
          {/* Menciut: hanya logonya, sebesar dan sejajar dengan ikon menu. */}
          <Brand className="px-2 group-data-[collapsible=icon]:size-11 group-data-[collapsible=icon]:min-h-0 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0 dense:group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:[&>span]:sr-only" />
        </SidebarHeader>
        <SidebarContent asChild>
          <nav aria-label="Navigasi utama">
            {/* Selagi sidebar terbuka, rak yang sedang dibuka disorot di daftarnya sendiri. */}
            <SidebarList items={mainNav.map((item) => (open && item.to === '/shelves' ? { ...item, end: true } : item))} />
            {manageNav && <SidebarList items={manageNav} label="Kelola" />}
            <SidebarShelves />
          </nav>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <UserMenu side="top" align="start">
                <SidebarMenuButton size="lg" aria-label={`Akun ${user?.display_name ?? ''}`.trim()}>
                  <UserAvatar />
                  <UserSummary />
                  <ChevronsUpDown aria-hidden className="ml-auto" />
                </SidebarMenuButton>
              </UserMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>

      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 bg-background/90 px-4 pt-[env(safe-area-inset-top)] backdrop-blur-md md:hidden">
        {/* Nama yang terpotong lebih buruk daripada logonya saja. */}
        <Brand className="h-14 [header:has([data-pending])>&>span]:sr-only" />
        <OfflineBadge />
        <UserMenu align="end">
          <Button
            variant="ghost"
            size="icon"
            className="-mr-1.5 rounded-full"
            aria-label="Akun dan tema"
          >
            <UserAvatar />
          </Button>
        </UserMenu>
      </header>

      <SidebarInset id="main" tabIndex={-1} className="min-w-0 outline-none">
        <div className="hidden items-center px-3 pt-3 md:flex">
          <SidebarTrigger />
          <OfflineBadge />
        </div>
        <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-4 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-8 md:pb-8 lg:px-10 lg:pb-10">
          <PasswordSuggestion />
          <Outlet />
        </div>
      </SidebarInset>

      <BottomNav items={bottomNav(user)} />
    </SidebarProvider>
  )
}

function Brand({ className }: { className?: string }) {
  return (
    <Link
      to="/"
      className={cn(
        'flex min-h-11 min-w-0 items-center gap-2.5 rounded-lg font-bold tracking-tight text-foreground',
        className,
      )}
    >
      <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
      <span className="truncate">Agam Bookshelf</span>
    </Link>
  )
}

function useIsActive() {
  const pathname = useLocation().pathname.replace(/\/+$/, '') || '/'
  return ({ to, end, includes }: NavItem) =>
    pathname === to || pathname === includes || (!end && pathname.startsWith(`${to}/`))
}

function SidebarList({ items, label }: { items: NavItem[]; label?: string }) {
  const isActive = useIsActive()
  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarGroupContent>
        <SidebarMenu aria-label={label}>
          {items.map((item) => (
            <SidebarMenuItem key={item.to}>
              <SidebarMenuButton asChild isActive={isActive(item)} tooltip={item.label}>
                <Link to={item.to} aria-current={isActive(item) ? 'page' : undefined}>
                  <item.icon aria-hidden />
                  <span>{item.label}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

function BottomNav({ items }: { items: NavItem[] }) {
  const isActive = useIsActive()
  return (
    <nav
      aria-label="Navigasi utama"
      className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/95 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] backdrop-blur-md md:hidden"
    >
      <ul className="mx-auto flex max-w-lg px-1">
        {items.map((item) => (
          <li key={item.to} className="min-w-0 flex-1">
            <Link
              to={item.to}
              aria-current={isActive(item) ? 'page' : undefined}
              className="group flex min-h-16 flex-col items-center justify-center gap-1 rounded-lg text-[0.6875rem] font-medium text-muted-foreground -outline-offset-2 aria-[current=page]:font-bold aria-[current=page]:text-primary"
            >
              <span className="grid h-7 w-14 place-items-center rounded-full transition-colors group-aria-[current=page]:bg-primary-soft">
                <item.icon aria-hidden className="size-5" />
              </span>
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
