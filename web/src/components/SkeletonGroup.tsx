import type { ReactNode } from 'react'

/** Mengumumkan status memuat satu kali, berapa pun jumlah `Skeleton` di dalamnya. */
export function SkeletonGroup({
  label = 'Memuat…',
  className,
  children,
}: {
  label?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div role="status" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  )
}
