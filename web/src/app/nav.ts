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

export const adminNav: (NavItem & { description: string })[] = [
  {
    to: '/admin/upload',
    label: 'Unggah buku',
    icon: Upload,
    description: 'Tambahkan PDF ke perpustakaan.',
  },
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

export const profileNav: NavItem = { to: '/profile', label: 'Profil', icon: UserRound }
