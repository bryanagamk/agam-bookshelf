import { useEffect, useEffectEvent, useRef } from 'react'

/**
 * Pasang ref-nya di elemen setelah daftar: `loadMore` dipanggil saat elemen itu mendekati layar.
 * Selama `enabled` salah (sedang memuat, gagal, sudah habis) tidak ada yang dipanggil.
 */
export function useLoadMore(enabled: boolean, loadMore: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const load = useEffectEvent(loadMore)
  useEffect(() => {
    if (!enabled || !ref.current) return
    // Dibuat ulang setelah tiap halaman, jadi layar yang belum penuh langsung memuat lagi.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) load()
      },
      { rootMargin: '800px' },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [enabled])
  return ref
}
