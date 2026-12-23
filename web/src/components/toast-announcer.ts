import { useSyncExternalStore } from 'react'

/** Pesan untuk region `role="alert"` di Toaster: error harus menyela, notifikasi lain tidak. */
let message = ''
let clearTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function set(next: string) {
  message = next
  listeners.forEach((notify) => notify())
}

export function announceAssertively(text: string): void {
  clearTimeout(clearTimer)
  // Spasi tak-putus membuat pesan yang sama dua kali tetap terhitung sebagai perubahan.
  set(message === text ? `${text}\u00a0` : text)
  // Teksnya sudah ada di kartu notifikasi: jangan tertinggal ganda bagi pembaca layar.
  clearTimer = setTimeout(() => set(''), 5000)
}

export function clearAnnouncement(): void {
  clearTimeout(clearTimer)
  set('')
}

export function useAssertiveMessage(): string {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    () => message,
  )
}
