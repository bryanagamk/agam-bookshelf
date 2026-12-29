import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from '@/components/toast'
import { careful } from '@/lib/preload'

const QUIET_MS = 200

/** Isi halaman didahulukan: di jaringan lambat keduanya berebut koneksi. */
async function untilQuiet(client: QueryClient) {
  do await new Promise((resolve) => setTimeout(resolve, QUIET_MS))
  while (client.isFetching() > 0)
}

/** Kode yang baru dimuat setelah halaman tampil. Dipakai deferred.tsx dan deferred-dialog.tsx. */
export function loadLater<T extends object>(load: () => Promise<T>) {
  let ready: T | undefined
  /** Yang gagal dicoba lagi pada panggilan berikutnya. */
  const loadOnce = async () => (ready ??= await careful(load))
  /** Dipakai bersama oleh semua tombol sejenis, mis. satu per baris. */
  let background: Promise<void> | undefined

  function useLoaded() {
    const client = useQueryClient()
    const [loaded, setLoaded] = useState(() => ready)
    useEffect(() => {
      let mounted = true
      background ??= untilQuiet(client)
      background.then(loadOnce).then(
        (value) => mounted && setLoaded(() => value),
        () => {}, // dicoba lagi saat ditekan
      )
      return () => {
        mounted = false
      }
    }, [client])
    return [loaded, (value: T) => setLoaded(() => value)] as const
  }
  return { loadOnce, useLoaded }
}

/** Versi baru di server bisa berarti berkasnya sudah tidak ada: hanya memuat ulang yang menolong. */
export function showLoadFailure(problem: string, reload = 'muat ulang halaman ini') {
  toast.error(
    onlineManager.isOnline()
      ? `${problem}. Periksa koneksi internet Anda lalu coba lagi, atau ${reload}.`
      : `${problem} karena tidak ada internet. Coba lagi setelah tersambung.`,
  )
}
