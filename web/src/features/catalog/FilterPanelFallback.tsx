import { SkeletonGroup } from '@/components/SkeletonGroup'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { reloadPage } from '@/lib/reload'
import { confirmReload } from '@/lib/unsaved-work'
import { PANEL_FILTERS } from './catalog-params'

export function FilterPanelSkeleton() {
  return (
    <SkeletonGroup label="Memuat filter…" className="grid gap-4">
      {['series', 'min_rating', ...PANEL_FILTERS].map((name) => (
        <div key={name} className="grid gap-4 rounded-2xl border bg-card p-4">
          <Skeleton className="h-5 w-20" />
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-4 w-4/5" />
          ))}
        </div>
      ))}
    </SkeletonGroup>
  )
}

/** Kode panelnya gagal dimuat, mis. karena aplikasi baru saja diperbarui. */
export function FilterPanelFailure() {
  return (
    <div className="rounded-2xl border bg-card p-4 text-sm">
      <p>Filter gagal dimuat.</p>
      <Button variant="link" className="px-0 dense:px-0" onClick={() => confirmReload() && void reloadPage()}>
        Muat ulang halaman
      </Button>
    </div>
  )
}
