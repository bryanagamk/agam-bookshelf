/** Kotak placeholder; atur ukuran lewat className. Bungkus grupnya dengan `SkeletonGroup`. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden className={`rounded-md bg-line motion-safe:animate-pulse ${className}`} />
}

/** Mengumumkan status memuat satu kali, berapa pun jumlah `Skeleton` di dalamnya. */
export function SkeletonGroup({
  label = 'Memuat…',
  className = '',
  children,
}: {
  label?: string
  className?: string
  children: React.ReactNode
}) {
  return (
    <div role="status" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  )
}
