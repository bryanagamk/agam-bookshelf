import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Notice } from './data/types'

/** Long enough to read it and reach the button, also with a screen reader. */
const DURATION = { info: 8000, error: 15_000 }

interface NoticeBarProps {
  notice: Notice | null
  /** Another bar has the place at the bottom of the screen. */
  hidden: boolean
  onClose: () => void
}

/**
 * What just happened, with the way back. Inside the reader instead of the app's notifications: it
 * needs a button, the reader's theme, and a place that does not cover the reader's controls.
 */
export function NoticeBar({ notice, hidden, onClose }: NoticeBarProps) {
  return (
    <div
      className={cn(
        'pointer-events-none absolute right-(--panel-right,0px) left-(--panel-left,0px) bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-20 flex justify-center px-2',
        // Above the dock of phones while that is shown.
        '[.agam-reader:has(.agam-chrome[data-visible=true])_&]:bottom-[calc(env(safe-area-inset-bottom)+8.5rem)]',
      )}
    >
      {/* Always there: screen readers only report changes of a region they know. */}
      <div role="status" className="max-w-full">
        {notice && !hidden && <Message notice={notice} onClose={onClose} />}
      </div>
    </div>
  )
}

function Message({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  /** Nobody should lose the button while reaching for it. */
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const timer = setTimeout(onClose, DURATION[notice.tone])
    return () => clearTimeout(timer)
  }, [held, notice, onClose])
  const { action } = notice
  return (
    <div
      className="agam-float pointer-events-auto flex min-h-13 max-w-md animate-in items-center gap-1 rounded-[1.75rem]! py-1 pr-1.5 pl-5 text-sm fade-in-0 slide-in-from-bottom-3"
      onPointerEnter={(event) => event.pointerType === 'mouse' && setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <p className={cn('py-1.5 pr-2', notice.tone === 'error' && 'text-destructive')}>
        {notice.text}
      </p>
      {action && (
        <Button
          variant="ghost"
          className="rounded-full px-4 font-semibold text-primary"
          onClick={() => {
            onClose()
            action.run()
          }}
        >
          {action.label}
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="rounded-full text-muted-foreground"
        aria-label="Tutup pesan"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}
