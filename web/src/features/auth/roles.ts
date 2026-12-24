import type { components } from '@/api/schema'

type User = components['schemas']['User']

export const ROLE_NAMES: Record<User['role'], string> = {
  admin: 'Admin',
  contributor: 'Kontributor',
  reader: 'Pembaca',
}

/** Admin dan kontributor. Buku mana yang boleh dikelola ditentukan server: `BookDetail.can_edit`. */
export const canUpload = (user: Pick<User, 'role'> | null | undefined): boolean =>
  user?.role === 'admin' || user?.role === 'contributor'
