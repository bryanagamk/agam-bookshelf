import {
  BookCopy,
  Highlighter,
  House,
  LibraryBig,
  type LucideIcon,
  SquareLibrary,
  Upload,
  UsersRound,
} from 'lucide-react'
import { achievementsPath } from '@/features/achievements/path'
import { canUpload } from '@/features/auth/roles'
import { catalogPath } from '@/features/catalog/catalog-path'

export interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  /** Aktif hanya bila path persis sama. */
  end?: boolean
  /** Halaman lain yang termasuk menu ini. */
  includes?: string
}

export const mainNav: NavItem[] = [
  { to: '/', label: 'Beranda', icon: House, end: true, includes: achievementsPath },
  { to: catalogPath, label: 'Katalog', icon: LibraryBig },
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

/**
 * Menu bawah ponsel: paling banyak 5 (D51), supaya tulisannya terbaca dan sasarannya cukup lebar.
 * Profil dan Kelola ada di menu akun, di kanan atas.
 */
export const bottomNav = (user: Parameters<typeof canUpload>[0]): NavItem[] =>
  canUpload(user) ? [...mainNav, { ...uploadNav, label: 'Unggah' }] : mainNav
