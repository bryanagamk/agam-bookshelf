import type { LucideIcon } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface ReaderBarProps {
  label: string
  /** Moves the focus into the bar, for what the user opened. */
  takeFocus?: boolean
  /** The bar went away with the focus in it, and nothing else took that. */
  onFocusLost?: () => void
  className?: string
  children: ReactNode
}

/** At the bottom of the screen: the menus of iOS and Android appear next to the selection. */
export function ReaderBar(props: ReaderBarProps) {
  const { label, takeFocus = false, onFocusLost, className, children } = props
  const bar = useRef<HTMLDivElement>(null)
  const focusLost = useRef(onFocusLost)
  useEffect(() => {
    focusLost.current = onFocusLost
  })
  useEffect(() => {
    const opener = document.activeElement
    if (takeFocus) bar.current?.focus({ preventScroll: true })
    return () => {
      // The bar is gone by now, and with it the focus.
      if (document.activeElement !== document.body) return
      const canReturn = opener instanceof HTMLElement && opener !== document.body
      if (takeFocus && canReturn && opener.isConnected) opener.focus({ preventScroll: true })
      else focusLost.current?.()
    }
  }, [takeFocus])
  return (
    <div className="pointer-events-none absolute right-(--panel-right,0px) left-(--panel-left,0px) bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-20 flex justify-center px-2">
      <div
        ref={bar}
        role="group"
        aria-label={label}
        data-reader-bar
        tabIndex={-1}
        className={cn(
          'agam-float pointer-events-auto flex max-w-full animate-in items-center rounded-[1.75rem]! px-1.5 py-1 outline-none select-none fade-in-0 slide-in-from-bottom-3',
          className,
        )}
        // Pressing a button with the mouse must not drop the selection.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        {children}
      </div>
    </div>
  )
}

interface BarButtonProps {
  icon: LucideIcon
  onClick: () => void
  className?: string
  children: ReactNode
}

/** An icon with its name below, as in the dock of the reader. */
export function BarButton({ icon: Icon, onClick, className, children }: BarButtonProps) {
  return (
    <Button
      variant="ghost"
      className={cn(
        'h-12 min-w-13 flex-col gap-1 rounded-2xl px-1.5 text-[0.6875rem] dense:h-12 dense:px-2',
        className,
      )}
      onClick={onClick}
    >
      <Icon aria-hidden="true" className="size-4.5" />
      <span className="leading-none">{children}</span>
    </Button>
  )
}
