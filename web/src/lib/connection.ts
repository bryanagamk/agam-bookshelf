import { onlineManager } from '@tanstack/react-query'

const CHECK_EVERY_MS = 15_000

/**
 * Tersambung lagi, tetapi browser tidak memberi tahu: iPhone kadang melewatkan `online` selama
 * aplikasi di latar belakang. Event-nya dikirim ulang, karena reader dan unggahan juga menunggunya.
 */
export function markOnline(): void {
  if (onlineManager.isOnline()) return
  onlineManager.setOnline(true)
  window.dispatchEvent(new Event('online'))
}

/**
 * Mencocokkan status offline saat aplikasi terlihat lagi, dan berkala selama offline. `askServer`
 * dipanggil bila browser masih bilang offline; jawaban apa pun memanggil `markOnline` (api/client.ts).
 */
export function watchConnection(askServer: () => void): () => void {
  function check() {
    if (document.visibilityState !== 'visible') return
    if (navigator.onLine) return markOnline()
    onlineManager.setOnline(false)
    askServer()
  }
  const timer = setInterval(() => {
    if (!onlineManager.isOnline()) check()
  }, CHECK_EVERY_MS)
  document.addEventListener('visibilitychange', check)
  window.addEventListener('pageshow', check)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('pageshow', check)
  }
}
