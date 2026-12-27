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
 * Mencocokkan status offline saat aplikasi terlihat lagi, dan berkala selama offline. Browser yang
 * bilang offline belum tentu benar, jadi statusnya baru berubah setelah `askServer`: isinya status
 * HTTP, atau gagal bila server tidak terjangkau.
 */
export function watchConnection(askServer: () => Promise<number>): () => void {
  let isAsking = false
  async function check() {
    if (document.visibilityState !== 'visible') return
    if (navigator.onLine) return markOnline()
    if (isAsking) return
    isAsking = true
    try {
      // 5xx: ada yang menjawab, tetapi aplikasinya belum bisa dipakai. Statusnya dibiarkan.
      if ((await askServer()) < 500) markOnline()
    } catch {
      if (!navigator.onLine) onlineManager.setOnline(false)
    } finally {
      isAsking = false
    }
  }
  const onShown = () => void check()
  const timer = setInterval(() => {
    if (!onlineManager.isOnline()) void check()
  }, CHECK_EVERY_MS)
  document.addEventListener('visibilitychange', onShown)
  window.addEventListener('pageshow', onShown)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', onShown)
    window.removeEventListener('pageshow', onShown)
  }
}
