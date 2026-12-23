import type { QueryClient } from '@tanstack/react-query'

interface Burst<Value> {
  /** Nilai terakhir yang pasti ada di server. Diperbarui oleh perubahan yang berhasil. */
  confirmed: Value
  /** Perubahan yang belum dijawab. */
  pending: number
}
type Bursts = Map<string, Burst<unknown>>

const QUERY_KEY = ['bursts']

/** Di cache query, yang dikosongkan setiap kali sesi berganti: yang tertunda tidak pernah selesai. */
function burstsOf(client: QueryClient): Bursts {
  const stored = client.getQueryData<Bursts>(QUERY_KEY)
  if (stored) return stored
  client.setQueryDefaults(QUERY_KEY, { gcTime: Infinity })
  const bursts: Bursts = new Map()
  client.setQueryData(QUERY_KEY, bursts)
  return bursts
}

/**
 * Perubahan beruntun atas satu hal, mis. toggle yang ditekan dua kali. Tampilannya mengikuti klik
 * terakhir, dan baru dicocokkan setelah semuanya dijawab. Yang gagal kembali ke nilai server, bukan
 * ke nilai klik sebelumnya, yang mungkin juga gagal.
 *
 * Panggil sebelum `await` pertama di `onMutate`: `current` dibaca hanya bila belum ada yang berjalan.
 */
export function joinBurst<Value>(client: QueryClient, key: string, current: () => Value) {
  const bursts = burstsOf(client)
  const burst = (bursts.get(key) as Burst<Value> | undefined) ?? {
    confirmed: current(),
    pending: 0,
  }
  bursts.set(key, burst)
  burst.pending += 1
  return {
    burst,
    /** `true` bila ini yang terakhir dijawab, dan sesinya masih yang sama. */
    leave() {
      burst.pending -= 1
      if (burst.pending > 0) return false
      bursts.delete(key)
      return client.getQueryData(QUERY_KEY) === bursts
    },
  }
}
