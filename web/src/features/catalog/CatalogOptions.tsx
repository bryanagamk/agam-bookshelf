import { SlidersHorizontal } from 'lucide-react'
import { useRef, useState } from 'react'
import { deferDialog } from '@/components/deferred-dialog'
import { Button } from '@/components/ui/button'
import { valuesOf } from './catalog-params'
import type { CatalogOptionsProps } from './OptionsPanel'

const OptionsPanel = deferDialog(() => import('./OptionsPanel'))

export function CatalogOptions(props: CatalogOptionsProps) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const title = props.filters.length > 0 ? 'Tampilan dan filter' : 'Tampilan dan urutan'
  const active = props.filters.flatMap((name) => valuesOf(props.params, name)).length
  return (
    <>
      <Button
        ref={trigger}
        variant="secondary"
        size="icon"
        className="relative size-12 rounded-full dense:size-12"
        aria-label={active ? `${title}, ${active} filter aktif` : title}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal aria-hidden className="size-5" />
        {active > 0 && (
          <span className="absolute top-2.5 right-2.5 size-2 rounded-full bg-primary ring-2 ring-secondary" />
        )}
      </Button>
      <OptionsPanel
        {...props}
        title={title}
        open={open}
        onClose={() => setOpen(false)}
        trigger={trigger}
      />
    </>
  )
}
