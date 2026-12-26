import { useSyncExternalStore } from 'react'

/** Hanya di Chromium: browser menawarkan pemasangan lewat dialognya sendiri. */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let offered: InstallPromptEvent | null = null
const listeners = new Set<() => void>()

function setOffered(next: InstallPromptEvent | null) {
  offered = next
  listeners.forEach((notify) => notify())
}

// Datang sekali, sering sebelum halaman Profil dibuka. Tidak ada spanduk; lihat InstallSection.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  setOffered(event as InstallPromptEvent)
})
window.addEventListener('appinstalled', () => setOffered(null))

/** Memasang aplikasi, atau `null` bila browser ini tidak menawarkannya. */
export function useInstallPrompt(): (() => Promise<void>) | null {
  const event = useSyncExternalStore(
    (notify) => {
      listeners.add(notify)
      return () => listeners.delete(notify)
    },
    () => offered,
  )
  if (!event) return null
  return async () => {
    await event.prompt()
    setOffered(null) // hanya bisa dipakai sekali
  }
}
