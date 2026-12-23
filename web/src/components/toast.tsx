import type { toast as SonnerToast } from 'sonner'
import { announceAssertively, clearAnnouncement } from './toast-announcer'

/**
 * sonner dimuat terpisah dari bundle awal (lihat Toaster.tsx). Notifikasi yang muncul sebelum ia
 * siap menunggu di sini, jadi tidak ada yang hilang.
 */
let connect: (sonner: typeof SonnerToast) => void
const ready = new Promise<typeof SonnerToast>((resolve) => {
  connect = resolve
})

/** Dipanggil oleh ui/sonner.tsx setelah terpasang. */
export const connectToaster = (sonner: typeof SonnerToast) => connect(sonner)

/** Bisa dipanggil dari mana saja, termasuk di luar komponen (mis. `onError` mutation). */
export const toast = {
  success: (message: string) =>
    void ready.then((sonner) => sonner.success(message, { duration: 5000 })),
  info: (message: string) => void ready.then((sonner) => sonner.info(message, { duration: 5000 })),
  error: (message: string) => {
    announceAssertively(message)
    // `off`: sudah dibacakan lewat region alert, jangan diulang oleh region polite milik sonner.
    const text = <span aria-live="off">{message}</span>
    void ready.then((sonner) => sonner.error(text, { duration: 10_000 }))
  },
  /** Menutup semua notifikasi, juga yang sedang dibacakan. */
  dismiss: () => {
    clearAnnouncement()
    void ready.then((sonner) => sonner.dismiss())
  },
}
