import { Link, NavLink, Outlet } from 'react-router'
import { useCurrentUser } from '@/features/auth/current-user'
import { adminHub, adminNav, mainNav, profileNav, type NavItem } from './nav'
import { ThemeSwitch } from './ThemeSwitch'

/** Kerangka semua halaman kecuali login dan reader: sidebar mulai 768px, bottom-nav di bawahnya. */
export function AppShell() {
  const { data: user } = useCurrentUser()
  const isAdmin = user?.role === 'admin'
  return (
    <div className="min-h-dvh md:flex">
      <aside className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col gap-6 overflow-y-auto border-r border-line bg-surface p-4 md:flex lg:w-64">
        <Brand />
        <nav aria-label="Navigasi utama" className="flex-1 space-y-6">
          <SidebarList items={mainNav} />
          {isAdmin && (
            <div>
              <p id="nav-admin" className="mb-1 px-3 text-xs font-semibold text-muted">
                Admin
              </p>
              <SidebarList items={adminNav} labelledBy="nav-admin" />
            </div>
          )}
        </nav>
        <div className="space-y-3">
          <SidebarLink item={{ ...profileNav, label: user?.display_name ?? profileNav.label }} />
          <ThemeSwitch />
        </div>
      </aside>

      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] md:hidden">
        <Brand />
        <ThemeSwitch />
      </header>

      <main
        id="main"
        tabIndex={-1}
        className="min-w-0 flex-1 px-4 py-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] outline-none md:px-6 md:pb-6 lg:px-10 lg:py-8"
      >
        <div className="mx-auto max-w-6xl">
          <Outlet />
        </div>
      </main>

      <nav
        aria-label="Navigasi utama"
        className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="flex">
          {[...mainNav, ...(isAdmin ? [adminHub] : []), profileNav].map((item) => (
            <li key={item.to} className="min-w-0 flex-1">
              <NavLink
                to={item.to}
                end={item.end}
                className="flex min-h-16 flex-col items-center justify-center gap-1 text-xs font-medium text-muted -outline-offset-2 aria-[current=page]:text-accent"
              >
                <item.icon aria-hidden className="size-6" />
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}

function Brand() {
  return (
    <Link to="/" className="flex min-h-11 items-center gap-2 font-semibold tracking-tight">
      <img src="/favicon.svg" alt="" className="size-7" />
      Agam Bookshelf
    </Link>
  )
}

function SidebarList({ items, labelledBy }: { items: NavItem[]; labelledBy?: string }) {
  return (
    <ul aria-labelledby={labelledBy} className="space-y-1">
      {items.map((item) => (
        <li key={item.to}>
          <SidebarLink item={item} />
        </li>
      ))}
    </ul>
  )
}

function SidebarLink({ item: { to, label, icon: Icon, end } }: { item: NavItem }) {
  return (
    <NavLink
      to={to}
      end={end}
      className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium text-muted hover:bg-hover hover:text-ink aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent"
    >
      <Icon aria-hidden className="size-5 shrink-0" />
      <span className="truncate">{label}</span>
    </NavLink>
  )
}
