import { Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { showError, useDeleteShelf, useUpdateShelf } from './mutations'
import type { Shelf } from './queries'
import ShelfDialog from './ShelfDialog'

export default function OwnerActions({ shelf }: { shelf: Shelf }) {
  const navigate = useNavigate()
  const update = useUpdateShelf(shelf)
  const remove = useDeleteShelf(shelf)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 pr-2 text-sm font-medium dense:min-h-9">
        <Switch
          checked={shelf.is_public}
          onCheckedChange={(is_public) =>
            update.mutate(
              { is_public },
              { onError: (error) => showError('Perubahan belum tersimpan.', error) },
            )
          }
        />
        Publik
      </label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" className="rounded-full" aria-label="Kelola rak">
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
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
