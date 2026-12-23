import type { ReactElement } from 'react'
import { deferMenu } from '@/components/deferred'
import type { Book } from '@/features/book/book'
import type { Shelf } from './queries'

export interface ShelfMenuProps {
  book: Pick<Book, 'id' | 'title'>
  /** Rak sendiri yang isinya sedang dilihat. */
  shelf?: Shelf
  /** Tombol pembukanya. */
  children: ReactElement
}

const Menu = deferMenu(async () => (await import('./ShelfMenuContent')).default, {
  className: 'w-64',
  align: 'end',
})

/** Centang rak sendiri untuk menyimpan buku ke sana. */
export function ShelfMenu(props: ShelfMenuProps) {
  return <Menu {...props} />
}
