import {
  BookCopy,
  Highlighter,
  LibraryBig,
  type LucideIcon,
  Settings2,
  SquareLibrary,
  Upload,
  UserRound,
  UsersRound,
} from 'lucide-react'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Aktif hanya bila path persis sama. */
  end?: boolean
}

export const mainNav: NavItem[] = [
  { to: '/', label: 'Katalog', icon: LibraryBig, end: true },
  { to: '/shelves', label: 'Rak', icon: SquareLibrary },
  { to: '/annotations', label: 'Anotasi', icon: Highlighter },
]

type AdminNavItem = NavItem & { description: string }

const uploadNav: AdminNavItem = {
  to: '/admin/upload',
  label: 'Unggah buku',
  icon: Upload,
  description: 'Tambahkan PDF ke perpustakaan.',
}

/** Kontributor hanya punya satu menu tambahan. */
export const contributorNav: NavItem[] = [uploadNav]

export const adminNav: AdminNavItem[] = [
  uploadNav,
  {
    to: '/admin/books',
    label: 'Koleksi',
    icon: BookCopy,
    description: 'Atur izin unduhan dan hapus banyak buku sekaligus.',
  },
  {
    to: '/admin/users',
    label: 'Pengguna',
    icon: UsersRound,
    description: 'Kelola akun dan peran pengguna.',
  },
]

/** Bottom-nav hanya muat ±5 item, jadi menu admin diringkas menjadi satu. */
export const adminHub: NavItem = { to: '/admin', label: 'Kelola', icon: Settings2 }

/** Di bottom-nav kontributor, menu itu langsung menggantikan Kelola. */
export const uploadTab: NavItem = { ...uploadNav, label: 'Unggah' }

export const profileNav: NavItem = { to: '/profile', label: 'Profil', icon: UserRound }
