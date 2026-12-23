import type { QueryClient } from '@tanstack/react-query'

interface Burst<Value> {
  /** Nilai terakhir yang pasti ada di server. Diperbarui oleh perubahan yang berhasil. */
  confirmed: Value
  /** Perubahan yang belum dijawab. */
  pending: number
}

const running = new WeakMap<QueryClient, Map<string, Burst<unknown>>>()

/**
 * Perubahan beruntun atas satu hal, mis. toggle yang ditekan dua kali. Tampilannya mengikuti klik
 * terakhir, dan baru dicocokkan setelah semuanya dijawab. Yang gagal kembali ke nilai server, bukan
 * ke nilai klik sebelumnya, yang mungkin juga gagal.
 *
 * Panggil sebelum `await` pertama di `onMutate`: `current` dibaca hanya bila belum ada yang berjalan.
 */
export function joinBurst<Value>(client: QueryClient, key: string, current: () => Value) {
  const bursts = running.get(client) ?? new Map<string, Burst<unknown>>()
  running.set(client, bursts)
  const burst = (bursts.get(key) as Burst<Value> | undefined) ?? {
    confirmed: current(),
    pending: 0,
  }
  bursts.set(key, burst)
  burst.pending += 1
  return {
    burst,
    /** `true` bila ini yang terakhir dijawab. */
    leave() {
      burst.pending -= 1
      if (burst.pending > 0) return false
      bursts.delete(key)
      return true
    },
  }
}
