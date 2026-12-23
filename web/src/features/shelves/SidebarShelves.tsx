import { useQuery } from '@tanstack/react-query'
import { NavLink, useLocation } from 'react-router'
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar'
import { shelfPath, shelvesQuery } from './queries'

/** Rak sendiri lalu rak publik orang lain. Bila gagal dimuat, halaman "Rak" yang menjelaskannya. */
export function SidebarShelves() {
  const { data: shelves = [] } = useQuery(shelvesQuery)
  const { pathname } = useLocation()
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
                    <NavLink to={shelfPath(id)} title={name}>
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
