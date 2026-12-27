import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ChevronsUpDown, Highlighter, House, LibraryBig, SquareLibrary, Upload } from 'lucide-react'
import { useEffect } from 'react'
import { Link, NavLink, Outlet, useSearchParams } from 'react-router'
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
import type { User } from '@/features/auth/current-user'
import type { NameFilter } from '@/features/catalog/catalog-params'
import { mostUsedQuery } from '@/features/catalog/queries'
import { writeSavedIds } from '@/features/offline/saved'
import { shelvesQuery } from '@/features/shelves/queries'
import { SidebarShelves } from '@/features/shelves/SidebarShelves'
import type { NavItem } from '../../../nav'
import { OfflineBadge } from '../../../OfflineBadge'
import { useSidebarState } from '../../../sidebar-state'
import { UserMenu } from '../../../UserMenu'
import { UserAvatar, UserSummary } from '../../../UserSummary'
import { BOOKS, paths, SAVED, seriesOf } from './data'

/** Bukan id pengguna mana pun di mock, supaya datanya tidak tercampur. */
const USER: User = {
  id: 9001,
  email: 'dian@example.com',
  display_name: 'Dian Lestari',
  role: 'contributor',
  password_change_suggested: false,
  created_at: '2026-11-01T00:00:00Z',
}

const names = (...items: [string, number][]) =>
  items.map(([name, book_count], id) => ({ id, name, book_count }))
const FILTERS: Record<NameFilter, ReturnType<typeof names>> = {
  language: names(['id', 13]),
  tag: names(['petualangan', 4], ['anak', 3], ['misteri', 3], ['sains', 3], ['masakan', 1]),
  author: names(['Arga Wicaksana', 4], ['Sekar Maheswari', 3], ['Tirta Lesmana', 3]),
  publisher: names(['Penerbit Lentera Laut', 7], ['Rumah Halaman', 4]),
  series: names(...seriesOf(BOOKS).map(({ name, books }): [string, number] => [name, books.length])),
}

/** Diisi di depan, jadi pratinjau tidak meminta apa pun ke server. */
function sampleClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(['auth', 'me'], USER)
  client.setQueryData(shelvesQuery.queryKey, [
    {
      id: 1,
      name: 'Bacaan malam',
      is_public: false,
      is_owner: true,
      owner: { id: USER.id, display_name: USER.display_name },
      book_count: 4,
    },
  ])
  for (const [name, items] of Object.entries(FILTERS))
    client.setQueryData(mostUsedQuery(name as NameFilter).queryKey, {
      pages: [{ items, next_cursor: null }],
      pageParams: [undefined],
    })
  return client
}
const client = sampleClient()
writeSavedIds(USER.id, SAVED)

const NAV: NavItem[] = [
  { to: paths.home, label: 'Beranda', icon: House },
  { to: paths.catalog, label: 'Katalog', icon: LibraryBig },
  { to: '/shelves', label: 'Rak', icon: SquareLibrary },
  { to: '/annotations', label: 'Anotasi', icon: Highlighter },
]
/** Hanya untuk yang boleh mengunggah. */
const UPLOAD: NavItem = { to: '/admin/upload', label: 'Unggah', icon: Upload }

/** `AppShell` dengan navigasi yang diusulkan; susunan dan kelasnya sama. */
export function Component() {
  const [open, setOpen] = useSidebarState()
  const offline = useSearchParams()[0].get('keadaan') === 'offline'
  useEffect(() => {
    onlineManager.setOnline(!offline)
    return () => onlineManager.setOnline(true)
  }, [offline])
  return (
    <QueryClientProvider client={client}>
      <SidebarProvider open={open} onOpenChange={setOpen} className="max-md:flex-col">
        <Sidebar variant="inset" collapsible="icon">
          <SidebarHeader>
            <Brand className="px-2 group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:min-h-0 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:[&>span]:sr-only" />
          </SidebarHeader>
          <SidebarContent asChild>
            <nav aria-label="Navigasi utama">
              <SidebarList items={NAV} />
              <SidebarList items={[{ ...UPLOAD, label: 'Unggah buku' }]} label="Kelola" />
              <SidebarShelves />
            </nav>
          </SidebarContent>
          <SidebarFooter>
            <SidebarMenu>
              <SidebarMenuItem>
                <UserMenu side="top" align="start">
                  <SidebarMenuButton size="lg" aria-label={`Akun ${USER.display_name}`}>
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
          <Brand className="h-14" />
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
            <Outlet />
          </div>
        </SidebarInset>

        <nav
          aria-label="Navigasi utama"
          className="fixed inset-x-0 bottom-0 z-20 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
        >
          <ul className="mx-auto flex max-w-lg px-1">
            {[...NAV, UPLOAD].map((item) => (
              <li key={item.to} className="min-w-0 flex-1">
                <NavLink
                  to={item.to}
                  className="group flex min-h-16 flex-col items-center justify-center gap-1 rounded-lg text-[0.6875rem] font-medium text-muted-foreground -outline-offset-2 aria-[current=page]:font-bold aria-[current=page]:text-primary"
                >
                  <span className="grid h-7 w-14 place-items-center rounded-full transition-colors group-aria-[current=page]:bg-primary-soft">
                    <item.icon aria-hidden className="size-5" />
                  </span>
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </SidebarProvider>
    </QueryClientProvider>
  )
}

const Brand = ({ className }: { className: string }) => (
  <Link
    to={paths.home}
    className={`flex min-h-11 min-w-0 items-center gap-2.5 rounded-lg font-bold tracking-tight text-foreground ${className}`}
  >
    <img src="/favicon.svg" alt="" className="size-7 shrink-0" />
    <span className="truncate">Agam Bookshelf</span>
  </Link>
)

const SidebarList = ({ items, label }: { items: NavItem[]; label?: string }) => (
  <SidebarGroup>
    {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
    <SidebarGroupContent>
      <SidebarMenu aria-label={label}>
        {items.map((item) => (
          <SidebarMenuItem key={item.to}>
            <NavLink to={item.to} className="block rounded-md">
              {({ isActive }) => (
                <SidebarMenuButton asChild isActive={isActive} tooltip={item.label}>
                  <span>
                    <item.icon aria-hidden />
                    <span>{item.label}</span>
                  </span>
                </SidebarMenuButton>
              )}
            </NavLink>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroupContent>
  </SidebarGroup>
)
