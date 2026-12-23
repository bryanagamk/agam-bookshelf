import { Pencil, Trash2 } from 'lucide-react'
import { useState, type ReactElement } from 'react'
import { useNavigate } from 'react-router'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toast } from '@/components/toast'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useDeleteShelf } from './mutations'
import type { Shelf } from './queries'
import ShelfDialog from './ShelfDialog'

export function OwnerMenu({
  shelf,
  defaultOpen,
  children,
}: {
  shelf: Shelf
  defaultOpen?: boolean
  children: ReactElement
}) {
  const navigate = useNavigate()
  const remove = useDeleteShelf(shelf)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  return (
    <>
      <DropdownMenu defaultOpen={defaultOpen}>
        <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <Pencil aria-hidden />
            Ganti nama
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
            <Trash2 aria-hidden />
            Hapus rak…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ShelfDialog open={renaming} onClose={() => setRenaming(false)} shelf={shelf} />
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`Hapus rak “${shelf.name}”?`}
        description="Buku-bukunya tetap ada di katalog."
        confirmLabel="Hapus rak"
        destructive
        onConfirm={async () => {
          await remove.request()
          await navigate('/shelves', { replace: true })
          remove.forget()
          toast.success('Rak dihapus')
        }}
      />
    </>
  )
}
