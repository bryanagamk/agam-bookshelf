import { pendingChanged, readKey } from './pending'
import {
  add,
  asPages,
  load,
  memory,
  union,
  without,
  type Covered,
  type Days,
  type ReadPages,
} from './read-pages'

/** Batas server: hari yang lebih lama tidak pernah diterima. */
const MAX_AGE_MS = 90 * 86_400_000

function store(user: number, days: Days, today: string): void {
  const kept: Days = {}
  for (const [day, books] of Object.entries(days)) {
    const isOld = Date.parse(today) - Date.parse(day) > MAX_AGE_MS
    for (const [book, pages] of Object.entries(books)) {
      const sent = isOld ? [] : without(pages.sent, pages.waiting)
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
    pendingChanged()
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
  pendingChanged()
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
  pendingChanged()
}

/** Panggil sebelum meminta pencapaian, dan simpan bersama jawabannya. */
export function sentReads(user: number): Covered {
  const covered: Covered = {}
  for (const [day, books] of Object.entries(load(user)))
    for (const [book, { sent }] of Object.entries(books))
      if (sent.length > 0) (covered[day] ??= {})[book] = sent
  return covered
}

/** Setelah jawabannya tersimpan: dari hari lain yang sudah termuat tidak perlu diingat lagi. */
export function forgetCovered(user: number, covered: Covered, today: string): void {
  const days = load(user)
  let isChanged = false
  for (const [day, books] of Object.entries(covered)) {
    for (const [book, pages] of Object.entries(books)) {
      const old = days[day]?.[book]
      if (day === today || !old) continue
      old.sent = without(old.sent, pages)
      isChanged = true
    }
  }
  // Tanpa memberi tahu: jawabannya belum tampil, dan angkanya tidak boleh turun sebelum itu.
  if (isChanged) store(user, days, today)
}

/**
 * Banyaknya halaman per hari yang belum termasuk di jawaban pencapaian dengan `covered` itu, sebagai
 * teks supaya bisa dibandingkan (`useSyncExternalStore`). Termasuk yang dikirim tab lain, atau sesaat
 * sebelum koneksinya putus. Tanpa `covered` (jawaban dari versi lama): hanya yang belum terkirim.
 */
export function unsentReads(user: number | undefined, covered?: Covered): string {
  const counts: [string, number][] = []
  for (const [day, books] of Object.entries(user === undefined ? {} : load(user))) {
    let count = 0
    for (const [book, { waiting, sent }] of Object.entries(books)) {
      const isNew = covered ? without(sent, asPages(covered[day]?.[book])) : []
      count += union(waiting, isNew).length
    }
    if (count > 0) counts.push([day, count])
  }
  return JSON.stringify(counts)
}

/** Setelah akun itu keluar. */
export function forgetReads(user: number): void {
  for (const [check, owner] of checks) {
    if (owner !== user) continue
    clearTimeout(check)
    checks.delete(check)
  }
  memory.delete(user)
  try {
    localStorage.removeItem(readKey(user))
  } catch {
    // Diblokir: tidak ada yang tersimpan.
  }
}
