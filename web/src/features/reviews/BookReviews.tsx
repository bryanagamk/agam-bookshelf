import { lazy, Suspense } from 'react'
import { useCurrentUser } from '@/features/auth/current-user'
import type Loaded from './Reviews'
import { ReviewsSkeleton } from './ReviewsSkeleton'

/** Di bawah isi halaman, jadi kodenya tidak ikut ditunggu. */
const Reviews = lazy(async (): Promise<{ default: typeof Loaded }> => {
  try {
    return await import('./Reviews')
  } catch {
    // Koneksi putus, atau versi baru dipasang: halaman bukunya tetap bisa dipakai.
    return { default: Unavailable }
  }
})

function Unavailable() {
  return <p role="alert">Ulasan gagal dimuat. Muat ulang halaman ini untuk mencoba lagi.</p>
}

/** Bagian di halaman detail buku; `className` adalah grid dua kolom halaman itu. */
export function BookReviews({ bookId, className }: { bookId: number; className: string }) {
  const { data: user } = useCurrentUser()
  if (!user) return null
  return (
    <section aria-labelledby="ulasan" className="mt-10 border-t pt-8">
      <h2 id="ulasan" className="mb-5 text-xl font-semibold">
        Ulasan
      </h2>
      <div className={className}>
        <Suspense fallback={<ReviewsSkeleton />}>
          <Reviews bookId={bookId} user={user} />
        </Suspense>
      </div>
    </section>
  )
}
