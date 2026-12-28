import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { isRefused } from '@/features/reader/progress/deliver'
import { isSignedIn } from '@/features/reader/progress/send'
import { localDay, readServerClock } from '@/features/reader/progress/serverClock'

/**
 * Yang sudah dirayakan di perangkat ini, mis. `goal:2026-12-26` atau `book:6`; `true` bila server
 * sudah mengetahuinya. Ditulis sebelum tampil, jadi kiriman yang gagal tidak membuatnya tampil lagi.
 */
type Marks = Record<string, boolean>

const markKey = (user: number) => `agam.celebrated.${user}`
/** Yang sudah terkirim masih berguna sebentar: jawaban yang diminta sebelum itu belum memuatnya. */
const SENT_KEPT = 20
const TIMEOUT = 30_000

/** Bila penyimpanan penuh atau diblokir: selama tab ini terbuka. `null`: dihapus. */
const memory = new Map<number, Record<string, boolean | null>>()

function read(user: number): Marks {
  let stored: unknown
  try {
    stored = JSON.parse(localStorage.getItem(markKey(user)) ?? 'null')
  } catch {
    // Rusak atau diblokir.
  }
  const entries = typeof stored === 'object' && stored !== null ? Object.entries(stored) : []
  const marks: Marks = Object.fromEntries(
    entries
      .filter(([mark]) => /^(goal:\d{4}-\d\d-\d\d|book:[1-9]\d*)$/.test(mark))
      .map(([mark, isSent]) => [mark, isSent === true]),
  )
  // Yang tersimpan bisa lebih lama, atau baru ditulis tab lain.
  for (const [mark, isSent] of Object.entries(memory.get(user) ?? {})) {
    if (isSent === null) delete marks[mark]
    else marks[mark] = isSent || marks[mark] === true
  }
  return marks
}

function write(user: number, marks: Marks, removed?: string): void {
  const sent = Object.keys(marks).filter((mark) => marks[mark])
  for (const mark of sent.slice(0, -SENT_KEPT)) delete marks[mark]
  try {
    localStorage.setItem(markKey(user), JSON.stringify(marks))
    memory.delete(user)
  } catch {
    const gone = Object.entries(memory.get(user) ?? {}).filter(([, isSent]) => isSent === null)
    memory.set(user, {
      ...Object.fromEntries(gone),
      ...marks,
      ...(removed !== undefined && { [removed]: null }),
    })
  }
}

export const goalMark = (day: string) => `goal:${day}`
export const bookMark = (id: number) => `book:${id}`

/** Seperti di server: setelah terbang ke barat, hari yang lebih akhir juga berlaku untuk hari ini. */
export const isCelebrated = (user: number, mark: string): boolean =>
  Object.keys(read(user)).some(
    (known) => known === mark || (mark.startsWith('goal:') && known.startsWith('goal:') && known > mark),
  )

/** Panggil tepat sebelum menampilkannya. */
export const markCelebrated = (user: number, mark: string): void =>
  write(user, { ...read(user), [mark]: false })

/** Setelah akun itu keluar. */
export function forgetCelebrated(user: number): void {
  memory.delete(user)
  try {
    localStorage.removeItem(markKey(user))
  } catch {
    // Diblokir: tidak ada yang tersimpan.
  }
}

function bodyOf(mark: string): components['schemas']['AchievementsUpdate'] {
  const value = mark.slice(5)
  return mark.startsWith('goal:')
    ? { goal_celebrated_on: value }
    : { celebrated_book_id: Number(value) }
}

/**
 * Memberi tahu server. Satu per satu: ia menyimpan semua isi kiriman atau tidak sama sekali. Yang
 * ditolak, mis. target yang lebih dari 90 hari lalu, tidak dikirim lagi. Isinya: apakah ada yang
 * diterima.
 */
export async function sendCelebrated(client: QueryClient, user: number): Promise<boolean> {
  let isAnySent = false
  const marks = Object.entries(read(user))
  for (const [mark] of marks.filter(([, isSent]) => !isSent)) {
    if (!onlineManager.isOnline() || !isSignedIn(client, user)) break
    let isFuture = false
    try {
      const startedAt = Date.now()
      const call = api.PATCH('/api/achievements', {
        body: bodyOf(mark),
        // Perayaannya bisa langsung ditinggalkan, mis. dengan menutup aplikasinya.
        keepalive: true,
        signal: AbortSignal.timeout(TIMEOUT),
      })
      void call.then(({ response }) => readServerClock(response, startedAt)).catch(() => {})
      await unwrap(call)
      isAnySent = true
    } catch (error) {
      if (!(error instanceof ApiError) || error.status === 0) break
      // 404: server versi lama; tandanya menunggu yang baru.
      if (!isRefused(error) || error.status === 404) continue
      // Dirayakan dengan jam yang maju: bila disimpan, ia menahan perayaan sampai tanggal itu.
      isFuture = mark.startsWith('goal:') && mark > goalMark(localDay())
    }
    // Selama itu akunnya bisa saja keluar, dan tandanya dihapus.
    const { [mark]: known, ...others } = read(user)
    if (known === undefined) continue
    if (isFuture) write(user, others, mark)
    else write(user, { ...others, [mark]: true })
  }
  return isAnySent
}
