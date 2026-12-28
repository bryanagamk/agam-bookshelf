import type { QueryClient } from '@tanstack/react-query'
import { writeLeaving, type Leaving } from '@/features/auth/leaving'
import { pendingTotal, progressKey, QUEUE_KEY, readKey, type Pending } from '@/lib/pending'
import { booksOf } from './library'
import { savedIds } from './saved'
import { sendAll } from './sync'
import { wipe } from './wipe'

export { wipe }

/** Berubah bila ada yang ditambah, dikirim, atau diubah. */
export function queueState(user: number): string {
  let queues = ''
  try {
    queues = Object.keys(localStorage)
      .filter(
        (key) =>
          Number(QUEUE_KEY.exec(key)?.[2]) === user ||
          key === progressKey(user) ||
          key === readKey(user),
      )
      .sort()
      .map((key) => key + localStorage.getItem(key))
      .join()
  } catch {
    // Penyimpanan diblokir: tidak ada antrean.
  }
  let hash = 0
  for (let i = 0; i < queues.length; i++) hash = (Math.imul(hash, 31) + queues.charCodeAt(i)) | 0
  return `${queues.length}.${hash}`
}

/** Ternyata sudah keluar. Yang ditulis sesudah ia memintanya belum pernah ia setujui untuk dibuang. */
export async function finishLeaving({ user, queue }: Leaving): Promise<void> {
  const isSame = queueState(user) === queue
  const done = wipe(user, !isSame)
  writeLeaving(null)
  await done
}

/** Selama ini pengguna mau menunggu; sisanya ditanyakan. */
const SEND_TIMEOUT_MS = 8000

/** Mengirim yang masih bisa dikirim. Isinya: apa yang hilang dari perangkat bila akun ini keluar. */
export async function beforeLeaving(
  client: QueryClient,
  user: number,
): Promise<Pending & { books: number }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SEND_TIMEOUT_MS)
  })
  // Juga bacaan yang belum dijawab saat posisi dan catatan sudah terkirim.
  const sent = sendAll(client, user).then(({ reads }) => reads)
  await Promise.race([sent.catch(() => {}), timeout])
  clearTimeout(timer)
  const books = await booksOf(user).then(
    ({ length }) => length,
    () => savedIds(user).size,
  )
  return { ...pendingTotal(user), books }
}
