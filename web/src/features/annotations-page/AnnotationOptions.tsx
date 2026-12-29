import { SlidersHorizontal } from 'lucide-react'
import { useRef, useState } from 'react'
import { deferDialog } from '@/components/deferred-dialog'
import { Button } from '@/components/ui/button'
import type { AnnotationOptionsProps } from './AnnotationOptionsPanel'
import { FILTERS } from './params'

const TITLE = 'Filter'

const AnnotationOptionsPanel = deferDialog(() => import('./AnnotationOptionsPanel'))

export function AnnotationOptions(props: AnnotationOptionsProps) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const active = FILTERS.filter((name) => props.params[name]).length
  return (
    <>
      <Button
        ref={trigger}
        variant="secondary"
        size="icon"
        className="relative size-12 rounded-full dense:size-12"
        aria-label={active ? `${TITLE}, ${active} aktif` : TITLE}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal aria-hidden className="size-5" />
        {active > 0 && (
          <span className="absolute top-2.5 right-2.5 size-2 rounded-full bg-primary ring-2 ring-secondary" />
        )}
      </Button>
      <AnnotationOptionsPanel
        {...props}
        title={TITLE}
        open={open}
        onClose={() => setOpen(false)}
        trigger={trigger}
      />
    </>
  )
}
