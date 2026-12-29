/** Service worker yang tidak menjawab (mis. versi sebelumnya) tidak boleh menahannya. */
const ANSWER_TIMEOUT_MS = 500

/**
 * Pakai ini, bukan `location.reload()`: service worker menjawab halaman dari salinan di perangkat, dan
 * memuat ulang harus mendapat versi server. `build`: versi yang dicari; bila service worker sudah
 * versi itu, salinannya cukup. `go`: untuk pindah ke alamat lain dengan muat penuh.
 */
export async function reloadPage({
  build,
  go = () => window.location.reload(),
}: { build?: string; go?: () => void } = {}): Promise<void> {
  const worker = navigator.serviceWorker?.controller
  if (worker)
    await new Promise<unknown>((resolve) => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = resolve
      setTimeout(resolve, ANSWER_TIMEOUT_MS)
      worker.postMessage({ type: 'reload', build }, [port2])
    })
  go()
}
