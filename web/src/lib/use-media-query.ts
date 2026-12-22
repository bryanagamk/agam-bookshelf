import { useCallback, useSyncExternalStore } from 'react'

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      const media = window.matchMedia(query)
      media.addEventListener('change', notify)
      return () => media.removeEventListener('change', notify)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches)
}

/** Di bawah breakpoint `md` (768px): bottom-nav, dan panel samping menjadi Sheet. */
export function useIsMobile(): boolean {
  return useMediaQuery('(width < 48rem)')
}
