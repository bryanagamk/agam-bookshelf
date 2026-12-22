import { useSyncExternalStore } from 'react'

function subscribeToDevicePixelRatio(onChange: () => void): () => void {
  // A resolution query matches one exact ratio, so it is re-created after every change.
  let query: MediaQueryList | null = null
  const listen = () => {
    query?.removeEventListener('change', listen)
    if (query) onChange()
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    query.addEventListener('change', listen)
  }
  listen()
  return () => query?.removeEventListener('change', listen)
}

/** Updates on browser zoom and when the window moves to another display. */
export function useDevicePixelRatio(): number {
  return useSyncExternalStore(subscribeToDevicePixelRatio, () => window.devicePixelRatio || 1)
}

export function isTouchDevice(): boolean {
  return window.matchMedia('(pointer: coarse)').matches
}
