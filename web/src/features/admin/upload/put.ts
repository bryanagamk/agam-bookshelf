import type { components } from '@/api/schema'
import { disconnectedError, storageError } from './upload-error'

/** Koneksi yang mati diam-diam (mis. pindah dari Wi-Fi ke seluler) tidak pernah melapor sendiri. */
const STALL_MS = 60_000

/**
 * Mengirim berkas langsung ke penyimpanan. XHR, karena `fetch` tidak melaporkan progres kirim.
 * URL-nya sudah memuat izinnya sendiri: cookie tidak ikut dikirim.
 */
export function put(
  target: components['schemas']['PresignedPut'],
  body: Blob,
  signal: AbortSignal,
  onProgress: (loaded: number) => void = () => {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const xhr = new XMLHttpRequest()
    let last = Date.now()
    const watch = setInterval(() => {
      if (Date.now() - last > STALL_MS) finish(() => reject(disconnectedError()))
    }, 5000)
    const onAbort = () => finish(() => reject(signal.reason as Error))
    function finish(settle: () => void) {
      clearInterval(watch)
      signal.removeEventListener('abort', onAbort)
      settle()
      xhr.abort()
    }
    signal.addEventListener('abort', onAbort)
    xhr.upload.onprogress = ({ loaded }) => {
      last = Date.now()
      onProgress(Math.min(loaded, body.size))
    }
    xhr.onload = () => {
      const { status } = xhr
      finish(() => (status >= 200 && status < 300 ? resolve() : reject(storageError(status))))
    }
    xhr.onerror = () => finish(() => reject(disconnectedError()))
    xhr.open(target.method, target.url)
    for (const [name, value] of Object.entries(target.headers)) xhr.setRequestHeader(name, value)
    xhr.send(body)
  })
}
