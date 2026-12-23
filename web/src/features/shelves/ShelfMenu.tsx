import { useQuery } from '@tanstack/react-query'
import { FolderMinus, Plus, RotateCw } from 'lucide-react'
import { lazy, Suspense, useRef, useState, type ReactElement } from 'react'
import { errorMessage } from '@/api/errors'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { toast } from '@/components/toast'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import type { Book } from '@/features/book/book'
import { bookQuery } from '@/features/book/queries'
import { focusMain } from '@/lib/focus-main'
import { useShelfBook } from './mutations'
import { shelvesQuery, type Shelf } from './queries'

const ShelfDialog = lazy(() => import('./ShelfDialog'))

export interface ShelfMenuProps {
  book: Pick<Book, 'id' | 'title'>
  /** Rak sendiri yang isinya sedang dilihat. */
  shelf?: Shelf
  defaultOpen?: boolean
  /** Tombol pembukanya. */
  children: ReactElement
}

/** Centang rak sendiri untuk menyimpan buku ke sana. */
export function ShelfMenu({ book, shelf, defaultOpen = false, children }: ShelfMenuProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [creating, setCreating] = useState<boolean | null>(null)
  const touch = useRef(false)
  const save = useShelfBook(book.id)
  return (
    <>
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
        <DropdownMenuContent align="end" className="w-64">
          {shelf && (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  save.mutate({ shelf, on: false, isListed: true })
                  // Bukunya, beserta tombol ini, hilang dari daftar.
                  setTimeout(focusMain)
                }}
              >
                <FolderMinus aria-hidden />
                Keluarkan dari rak ini
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuLabel>{shelf ? 'Simpan juga ke rak' : 'Simpan ke rak'}</DropdownMenuLabel>
          {/* Hanya raknya yang bergulir: "Rak baru…" selalu terlihat. */}
          <div className="max-h-[max(6rem,min(18rem,calc(var(--radix-dropdown-menu-content-available-height)-11rem)))] overflow-y-auto">
            <ShelfChoices
              bookId={book.id}
              without={shelf?.id}
              onChange={(target, on) => save.mutate({ shelf: target, on })}
            />
          </div>
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <Plus aria-hidden />
            Rak baru…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {creating !== null && (
        <Suspense>
          <ShelfDialog
            open={creating}
            onClose={() => setCreating(false)}
            onCreated={(created) =>
              save.mutate(
                { shelf: created, on: true },
                { onSuccess: () => toast.success(`Disimpan ke “${created.name}”`) },
              )
            }
          />
        </Suspense>
      )}
    </>
  )
}

/** Baru meminta data setelah menunya dibuka. */
function ShelfChoices({
  bookId,
  without,
  onChange,
}: {
  bookId: number
  without?: number
  onChange: (shelf: Shelf, on: boolean) => void
}) {
  const shelves = useQuery(shelvesQuery)
  const book = useQuery(bookQuery(bookId))
  if (shelves.data && book.data) {
    const inside = book.data.my_shelf_ids
    return shelves.data
      .filter((shelf) => shelf.is_owner && shelf.id !== without)
      .map((shelf) => (
        <DropdownMenuCheckboxItem
          key={shelf.id}
          checked={inside.includes(shelf.id)}
          // Tetap terbuka: buku bisa disimpan ke beberapa rak sekaligus.
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={(checked) => onChange(shelf, checked)}
        >
          <span className="line-clamp-2 break-words">{shelf.name}</span>
        </DropdownMenuCheckboxItem>
      ))
  }
  const failed = shelves.error ? shelves : book.error ? book : null
  if (failed) {
    return (
      <>
        <p role="alert" className="px-3 py-2 text-sm text-muted-foreground">
          Rak gagal dimuat. {errorMessage(failed.error)}
        </p>
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault()
            if (shelves.error) void shelves.refetch()
            if (book.error) void book.refetch()
          }}
        >
          <RotateCw aria-hidden />
          Coba lagi
        </DropdownMenuItem>
      </>
    )
  }
  return (
    <SkeletonGroup label="Memuat rak…" className="grid gap-3 px-3 py-3">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-4 w-40" />
    </SkeletonGroup>
  )
}
