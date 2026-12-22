import { Highlighter, Library, Settings, Upload, UserRound, Users, WalletCards } from 'lucide-react'

export interface NavItem {
  to: string
  label: string
  icon: typeof Library
  /** Aktif hanya bila path persis sama. */
  end?: boolean
}

export const mainNav: NavItem[] = [
  { to: '/', label: 'Katalog', icon: Library, end: true },
  { to: '/shelves', label: 'Rak', icon: WalletCards },
  { to: '/annotations', label: 'Anotasi', icon: Highlighter },
]

export const adminNav: NavItem[] = [
  { to: '/admin/upload', label: 'Unggah buku', icon: Upload },
  { to: '/admin/users', label: 'Pengguna', icon: Users },
]

/** Bottom-nav hanya muat ±5 item, jadi menu admin diringkas menjadi satu. */
export const adminHub: NavItem = { to: '/admin', label: 'Kelola', icon: Settings }

export const profileNav: NavItem = { to: '/profile', label: 'Profil', icon: UserRound }
