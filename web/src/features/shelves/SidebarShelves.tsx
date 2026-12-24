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
import { shelfPath, shelvesQuery } from './queries'

/** Rak sendiri lalu rak publik orang lain. Bila gagal dimuat, halaman "Rak" yang menjelaskannya. */
export function SidebarShelves() {
  // Kerangka halaman tampil sebelum diketahui ada yang masuk.
  const isSignedIn = useCurrentUser().data !== undefined
  const { data: shelves = [] } = useQuery({ ...shelvesQuery, enabled: isSignedIn })
  const { pathname } = useLocation()
  const active = useRef<HTMLAnchorElement>(null)
  const isLoaded = shelves.length > 0
  useEffect(() => {
    // Jangan dikembalikan dari effect: di browser baru hasilnya Promise.
    void active.current?.scrollIntoView({ block: 'nearest' })
  }, [pathname, isLoaded])
  const groups = [
    { label: 'Rak saya', items: shelves.filter((shelf) => shelf.is_owner) },
    { label: 'Dari pembaca lain', items: shelves.filter((shelf) => !shelf.is_owner) },
  ]
  return groups.map(
    ({ label, items }) =>
      items.length > 0 && (
        <SidebarGroup key={label} className="group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel>{label}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu aria-label={label}>
              {items.map(({ id, name }) => (
                <SidebarMenuItem key={id}>
                  <SidebarMenuButton asChild isActive={pathname === shelfPath(id)}>
                    <NavLink
                      ref={pathname === shelfPath(id) ? active : undefined}
                      to={shelfPath(id)}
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
