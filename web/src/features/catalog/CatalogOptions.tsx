import { SlidersHorizontal } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { valuesOf } from './catalog-params'
import type { CatalogOptionsProps } from './OptionsPanel'

/** Tidak dibutuhkan untuk tampilan pertama, jadi dimuat setelahnya. */
const loadPanel = () => import('./OptionsPanel')
const OptionsPanel = lazy(loadPanel)

export function CatalogOptions(props: CatalogOptionsProps) {
  const [open, setOpen] = useState(false)
  const [opened, setOpened] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const title = props.filters.length > 0 ? 'Tampilan dan filter' : 'Tampilan dan urutan'
  const active = props.filters.flatMap((name) => valuesOf(props.params, name)).length
  useEffect(() => {
    // Gagal di sini tidak apa-apa: dicoba lagi saat dibuka.
    loadPanel().catch(() => {})
  }, [])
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
        onClick={() => {
          setOpened(true)
          setOpen(!open)
        }}
      >
        <SlidersHorizontal aria-hidden className="size-5" />
        {active > 0 && (
          <span className="absolute top-2.5 right-2.5 size-2 rounded-full bg-primary ring-2 ring-secondary" />
        )}
      </Button>
      {opened && (
        <Suspense>
          <OptionsPanel
            {...props}
            title={title}
            open={open}
            onClose={() => setOpen(false)}
            trigger={trigger}
          />
        </Suspense>
      )}
    </>
  )
}
