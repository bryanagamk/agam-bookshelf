import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { SkeletonGroup } from '@/components/SkeletonGroup'
import { usePortalContainer } from '@/components/ui/portal-container'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

export interface MenuLook {
  /** Lebar menunya. */
  className: string
  align: 'start' | 'center' | 'end'
}

const GAP = 4

/** Untuk `collisionPadding` menunya juga, supaya ia muncul tepat di tempat penandanya. */
export const MENU_MARGIN = 8

/** Tempat menu yang kodenya masih dimuat (lihat deferred.tsx). Fokus tetap di tombolnya. */
export function MenuPlaceholder({
  trigger,
  className,
  align,
  onCancel,
}: {
  trigger: RefObject<HTMLElement | null>
  className: string
  align: MenuLook['align']
  onCancel: () => void
}) {
  const container = usePortalContainer()
  const box = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const place = () => {
      if (!trigger.current || !box.current) return
      const button = trigger.current.getBoundingClientRect()
      const { offsetWidth: width, offsetHeight: height, style } = box.current
      const left = {
        start: button.left,
        center: button.left + (button.width - width) / 2,
        end: button.right - width,
      }[align]
      // Tanpa bilah gulir, seperti menunya.
      const right = document.documentElement.clientWidth - width - MENU_MARGIN
      style.left = `${Math.max(MENU_MARGIN, Math.min(left, right))}px`
      const fits = button.bottom + GAP + height + MENU_MARGIN <= window.innerHeight
      style.top = `${fits ? button.bottom + GAP : button.top - GAP - height}px`
    }
    place()
    // `capture`: yang digulir bisa juga bagian halaman, dan event-nya tidak naik ke window.
    const options = { capture: true, passive: true }
    window.addEventListener('scroll', place, options)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, options)
      window.removeEventListener('resize', place)
    }
  }, [trigger, align])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Tab') onCancel()
    }
    const onPointerDown = ({ target }: PointerEvent) => {
      const isInside = [trigger, box].some(({ current }) => current?.contains(target as Node))
      if (!isInside) onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [trigger, onCancel])

  return createPortal(
    <div
      ref={box}
      // Jangan mengambil fokus dari tombolnya.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      // Tertunda, supaya tidak berkedip bila menunya segera tiba.
      className={cn(
        'fixed z-50 animate-in rounded-xl border bg-popover p-1 shadow-md delay-150 fill-mode-backwards fade-in-0',
        className,
      )}
    >
      <SkeletonGroup label="Memuat menu…" className="grid gap-5 px-2.5 py-3.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-4 w-28" />
      </SkeletonGroup>
    </div>,
    container ?? document.body,
  )
}
