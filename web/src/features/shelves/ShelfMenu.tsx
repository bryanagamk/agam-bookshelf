import { lazy, Suspense, useRef, useState, type ComponentType, type ReactElement } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { Book } from '@/features/book/book'
import type { Shelf } from './queries'

export interface ShelfMenuProps {
  book: Pick<Book, 'id' | 'title'>
  /** Rak sendiri yang isinya sedang dilihat. */
  shelf?: Shelf
  /** Tombol pembukanya. */
  children: ReactElement
}

const Content = lazy(
  async (): Promise<{ default: ComponentType<Omit<ShelfMenuProps, 'children'>> }> => {
    try {
      return await import('./ShelfMenuContent')
    } catch {
      return { default: Failed }
    }
  },
)

const Failed = () => (
  <DropdownMenuContent align="end" className="w-64">
    <p role="alert" className="px-3 py-2 text-sm text-muted-foreground">
      Menu gagal dimuat. Muat ulang halaman ini.
    </p>
  </DropdownMenuContent>
)

/**
 * Centang rak sendiri untuk menyimpan buku ke sana. Hanya isinya yang dimuat belakangan: tombolnya
 * terpasang sejak awal dan tidak pernah diganti, jadi tekanan atau fokus padanya tidak hilang.
 */
export function ShelfMenu({ book, shelf, children }: ShelfMenuProps) {
  const [open, setOpen] = useState(false)
  const touch = useRef(false)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        asChild
        // Radix membuka saat ditekan; dengan jari itu juga terjadi ketika sekadar menggulir.
        onPointerDown={(event) => {
          touch.current = event.pointerType !== 'mouse'
          if (touch.current) event.preventDefault()
        }}
        onClick={() => {
          if (touch.current) setOpen(true)
          touch.current = false
        }}
      >
        {children}
      </DropdownMenuTrigger>
      <Suspense>
        <Content book={book} shelf={shelf} />
      </Suspense>
    </DropdownMenu>
  )
}
