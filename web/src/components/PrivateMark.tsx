import { Lock } from 'lucide-react'
import { cn } from '@/lib/utils'

/** Tanda buku yang hanya terlihat oleh pengunggahnya dan admin. Tidak di atas sampul: tempat tanda lain. */
export function PrivateMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-secondary px-2 text-xs leading-none font-semibold whitespace-nowrap text-secondary-foreground ring-1 ring-foreground/20 ring-inset',
        className,
      )}
    >
      <Lock aria-hidden className="size-3" />
      Privat
    </span>
  )
}
