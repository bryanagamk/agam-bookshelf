import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { NavLink, useLocation } from 'react-router'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { useCurrentUser } from '@/features/auth/current-user'
import { useSavedIds } from '@/features/offline/saved'
import { OFFLINE_SHELF } from '@/features/offline/shelf'
import { MY_BOOKS, MY_BOOKS_SHELF, useMyBooksShelf } from './my-books'
import { shelfPath, shelvesQuery, type Shelf } from './queries'

const toItem = ({ id, name }: Shelf) => ({ to: shelfPath(id), name })

/** Rak di perangkat ini, rak sendiri (yang otomatis lebih dulu), lalu rak publik orang lain. Bila gagal dimuat, halaman "Rak" yang menjelaskannya. */
export function SidebarShelves() {
  // Kerangka halaman tampil sebelum diketahui ada yang masuk.
  const user = useCurrentUser().data?.id
  const isSignedIn = user !== undefined
  const hasOffline = useSavedIds(user).size > 0
  const { data: shelves = [] } = useQuery({ ...shelvesQuery, enabled: isSignedIn })
  const hasMyBooks = useMyBooksShelf().exists
  const { pathname } = useLocation()
  const active = useRef<HTMLAnchorElement>(null)
  const isLoaded = shelves.length > 0 || hasMyBooks
  useEffect(() => {
    // Jangan dikembalikan dari effect: di browser baru hasilnya Promise.
    void active.current?.scrollIntoView({ block: 'nearest' })
  }, [pathname, isLoaded])
  const groups = [
    { label: 'Di perangkat ini', items: hasOffline ? [{ to: OFFLINE_SHELF, name: 'Offline' }] : [] },
    {
      label: 'Rak saya',
      items: [
        ...(hasMyBooks ? [{ to: MY_BOOKS_SHELF, name: MY_BOOKS }] : []),
        ...shelves.filter((shelf) => shelf.is_owner).map(toItem),
      ],
    },
    { label: 'Dari pembaca lain', items: shelves.filter((shelf) => !shelf.is_owner).map(toItem) },
  ]
  return groups.map(
    ({ label, items }) =>
      items.length > 0 && (
        <SidebarGroup key={label} className="group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel>{label}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu aria-label={label}>
              {items.map(({ to, name }) => (
                <SidebarMenuItem key={to}>
                  <SidebarMenuButton asChild isActive={pathname === to}>
                    <NavLink
                      ref={pathname === to ? active : undefined}
                      to={to}
                      title={name}
                    >
                      <span>{name}</span>
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ),
  )
}
