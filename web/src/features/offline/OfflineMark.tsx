import { CloudCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * Tanda buku yang tersimpan di perangkat, sama di semua daftar. Tidak tembus pandang dan bergaris
 * tepi, supaya terbaca di atas sampul warna apa pun. `children`: keadaan lain, mis. sedang disimpan.
 */
export function OfflineMark({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-primary-soft px-2 text-xs leading-none font-semibold whitespace-nowrap text-primary-soft-foreground tabular-nums ring-1 ring-primary-soft-foreground/25',
        className,
      )}
    >
      {children ?? (
        <>
          <CloudCheck aria-hidden className="size-3.5" />
          <span className="sr-only">Tersimpan </span>
          <span>Offline</span>
        </>
      )}
    </span>
  )
}
