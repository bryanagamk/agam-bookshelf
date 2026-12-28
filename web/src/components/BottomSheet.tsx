import { useRef, useState, type ComponentProps, type PointerEvent, type ReactNode } from 'react'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

interface BottomSheetProps extends Pick<
  ComponentProps<typeof SheetContent>,
  'overlay' | 'onOpenAutoFocus' | 'onCloseAutoFocus' | 'aria-describedby'
> {
  open: boolean
  onClose: () => void
  title: string
  /** Isi panjang: mulai setengah layar, tarik ke atas untuk melebarkannya. */
  expandable?: boolean
  className?: string
  children: ReactNode
}

const CLOSE_DISTANCE = 80
const FLICK_SPEED = 0.5 // px/ms

/** Sheet bawah untuk ponsel: tarik gagangnya ke bawah untuk menutup. */
export function BottomSheet({
  open,
  onClose,
  title,
  expandable = false,
  className,
  children,
  ...content
}: BottomSheetProps) {
  const [expanded, setExpanded] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; time: number } | null>(null)

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || event.button !== 0) return
    drag.current = { y: event.clientY, time: event.timeStamp }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function onPointerMove(event: PointerEvent) {
    if (!drag.current || !panel.current) return
    const distance = event.clientY - drag.current.y
    // Ke atas hanya sedikit mengikuti jari: tanda bahwa arahnya dikenali.
    const shift = distance > 0 ? distance : Math.max(distance / 4, -24)
    panel.current.style.transition = 'none'
    panel.current.style.transform = `translateY(${shift}px)`
  }
  function onPointerEnd(event: PointerEvent) {
    const start = drag.current
    drag.current = null
    if (!start || !panel.current) return
    panel.current.style.transition = ''
    panel.current.style.transform = ''
    if (event.type === 'pointercancel') return
    const distance = event.clientY - start.y
    const speed = distance / Math.max(1, event.timeStamp - start.time)
    if (distance > CLOSE_DISTANCE || (distance > 20 && speed > FLICK_SPEED)) {
      if (expanded && distance < 2 * CLOSE_DISTANCE) setExpanded(false)
      else onClose()
    } else if (expandable && distance < -20) {
      setExpanded(true)
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) return
        setExpanded(false)
        onClose()
      }}
    >
      <SheetContent
        ref={panel}
        side="bottom"
        aria-describedby={undefined}
        className={cn(
          'mx-auto max-w-lg transition-[height,transform] duration-200 motion-reduce:transition-none',
          expandable && (expanded ? 'h-[92dvh] max-h-[92dvh]' : 'h-[62dvh]'),
          className,
        )}
        {...content}
      >
        <div
          className="relative shrink-0 cursor-grab touch-none px-5 pt-5 pb-3 select-none before:absolute before:top-2 before:left-1/2 before:h-1 before:w-9 before:-translate-x-1/2 before:rounded-full before:bg-input/60"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
        >
          <SheetTitle className="pr-10">{title}</SheetTitle>
        </div>
        {children}
      </SheetContent>
    </Sheet>
  )
}
