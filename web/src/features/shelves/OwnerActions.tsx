import { Ellipsis } from 'lucide-react'
import { deferMenu } from '@/components/deferred'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { showError, useUpdateShelf } from './mutations'
import type { Shelf } from './queries'

const OwnerMenu = deferMenu(async () => (await import('./OwnerMenu')).OwnerMenu, {
  className: 'w-44',
  align: 'end',
})

export default function OwnerActions({ shelf }: { shelf: Shelf }) {
  const update = useUpdateShelf(shelf)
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
      <OwnerMenu shelf={shelf}>
        <Button variant="secondary" size="icon" className="rounded-full" aria-label="Kelola rak">
          <Ellipsis aria-hidden />
        </Button>
      </OwnerMenu>
    </>
  )
}
