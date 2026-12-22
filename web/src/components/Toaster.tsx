import { CircleAlert, CircleCheck, Info, X } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './Button'
import { toast, toastStore, type ToastItem, type ToastTone } from './toast'

const DURATION_MS: Record<ToastTone, number> = { success: 5000, info: 5000, error: 10_000 }
const ICONS = { success: CircleCheck, info: Info, error: CircleAlert }

/**
 * Pasang sekali di App. Kedua live region selalu ada di DOM (pembaca layar mengabaikan region
 * yang baru muncul bersama isinya) dan berada di luar #root agar tidak ikut inert saat modal buka.
 */
export function Toaster() {
  const items = useSyncExternalStore(toastStore.subscribe, toastStore.get)
  return createPortal(
    <div className="pointer-events-none fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 md:inset-x-auto md:right-6 md:bottom-6 md:items-end">
      <div role="status" aria-live="polite" className="contents">
        {items
          .filter((item) => item.tone !== 'error')
          .map((item) => (
            <ToastCard key={item.id} item={item} />
          ))}
      </div>
      <div role="alert" aria-live="assertive" className="contents">
        {items
          .filter((item) => item.tone === 'error')
          .map((item) => (
            <ToastCard key={item.id} item={item} />
          ))}
      </div>
    </div>,
    document.body,
  )
}

function ToastCard({ item }: { item: ToastItem }) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = hovered || focused
  const Icon = ICONS[item.tone]

  useEffect(() => {
    if (paused) return
    const timer = setTimeout(() => toast.dismiss(item.id), DURATION_MS[item.tone])
    return () => clearTimeout(timer)
  }, [item, paused])

  return (
    <div
      className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-line bg-surface py-1 pr-1 pl-4 text-ink shadow-lg"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <Icon
        aria-hidden
        className={`mt-3 size-5 shrink-0 ${item.tone === 'error' ? 'text-danger' : 'text-accent'}`}
      />
      <p className="min-w-0 flex-1 py-3 text-sm break-words">{item.message}</p>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Tutup notifikasi"
        onClick={() => toast.dismiss(item.id)}
      >
        <X aria-hidden className="size-4" />
      </Button>
    </div>
  )
}
