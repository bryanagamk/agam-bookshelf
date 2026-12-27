import type { QueryClient } from '@tanstack/react-query'
import { pendingTotal, type Pending } from '@/lib/pending'
import { booksOf } from './library'
import { sendAll } from './sync'

export { wipe } from './wipe'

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
  await Promise.race([sendAll(client, user).catch(() => {}), timeout])
  clearTimeout(timer)
  const books = await booksOf(user).catch(() => [])
  return { ...pendingTotal(user), books: books.length }
}
