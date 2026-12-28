import { pendingChanged, readKey } from './pending'
import {
  add,
  load,
  memory,
  union,
  waitingReads,
  without,
  type Days,
  type ReadPages,
} from './read-pages'

/** Sudah diterima server, tetapi jawaban pencapaian yang tampil belum tentu memuatnya. */
let confirmed: (ReadPages & { user: number })[] = []

function store(user: number, days: Days, today: string): void {
  const kept: Days = {}
  for (const [day, books] of Object.entries(days)) {
    for (const [book, pages] of Object.entries(books)) {
      const sent = day === today ? without(pages.sent, pages.waiting) : []
      if (pages.waiting.length + sent.length > 0)
        add(kept, day, book, { waiting: pages.waiting, sent })
    }
  }
  try {
    if (Object.keys(kept).length === 0) localStorage.removeItem(readKey(user))
    else localStorage.setItem(readKey(user), JSON.stringify(kept))
    memory.delete(user)
  } catch {
    memory.set(user, kept)
  }
  pendingChanged()
}

const CHECK_MS = 250
const checks = new Map<ReturnType<typeof setTimeout>, number>()

/** Mencatat satu halaman, sebelum dikirim. Yang sudah tercatat hari itu tidak menambah apa pun. */
export function addRead(user: number, { day, book, pages }: ReadPages, today: string): void {
  const put = () => {
    const days = load(user)
    const old = days[day]?.[book]
    const waiting = without(pages, [...(old?.waiting ?? []), ...(old?.sent ?? [])])
    if (waiting.length === 0) return
    add(days, day, String(book), { waiting, sent: [] })
    store(user, days, today)
  }
  put()
  // Tab lain yang menulis pada saat yang sama bisa menimpanya dengan isi yang lebih lama.
  const check = setTimeout(() => {
    checks.delete(check)
    put()
  }, CHECK_MS)
  checks.set(check, user)
}

/** Hanya halaman di kiriman itu: yang dibaca sementara itu tetap menunggu. */
export function markSent(user: number, { day, book, pages }: ReadPages, today: string): void {
  confirmed.push({ user, day, book, pages })
  dropWaiting(user, { day, book, pages }, today, pages)
}

/** Ditolak server, dan akan ditolak lagi. */
export function dropWaiting(
  user: number,
  { day, book, pages }: ReadPages,
  today: string,
  sent: number[] = [],
): void {
  const days = load(user)
  const old = days[day]?.[book] ?? { waiting: [], sent: [] }
  ;(days[day] ??= {})[book] = {
    waiting: without(old.waiting, pages),
    sent: union(old.sent, sent),
  }
  store(user, days, today)
}

/** Dicatat dengan jam yang maju: `day` belum terjadi, jadi halamannya dibaca hari ini. */
export function moveToToday(user: number, day: string, today: string): void {
  const days = load(user)
  for (const [book, { waiting }] of Object.entries(days[day] ?? {})) {
    const sent = days[today]?.[book]?.sent ?? []
    add(days, today, book, { waiting: without(waiting, sent), sent: [] })
  }
  delete days[day]
  store(user, days, today)
}

/**
 * Banyaknya halaman per hari yang belum termasuk di jawaban pencapaian terakhir, sebagai teks supaya
 * bisa dibandingkan (`useSyncExternalStore`).
 */
export function unsentReads(user: number | undefined): string {
  const days: Days = {}
  if (user !== undefined) {
    for (const { day, book, pages } of [
      ...waitingReads(user),
      ...confirmed.filter((sent) => sent.user === user),
    ])
      add(days, day, String(book), { waiting: pages, sent: [] })
  }
  return JSON.stringify(
    Object.entries(days).map(([day, books]) => [
      day,
      Object.values(books).reduce((count, { waiting }) => count + waiting.length, 0),
    ]),
  )
}

/** Panggil sebelum meminta pencapaian; hasilnya, setelah dijawab: jawabannya memuat semua itu. */
export function coverReads(): () => void {
  const known = new Set(confirmed)
  return () => {
    confirmed = confirmed.filter((sent) => !known.has(sent))
  }
}

/** Setelah akun itu keluar. */
export function forgetReads(user: number): void {
  for (const [check, owner] of checks) {
    if (owner !== user) continue
    clearTimeout(check)
    checks.delete(check)
  }
  memory.delete(user)
  confirmed = confirmed.filter((sent) => sent.user !== user)
  try {
    localStorage.removeItem(readKey(user))
  } catch {
    // Diblokir: tidak ada yang tersimpan.
  }
}
