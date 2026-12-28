import { readKey } from './pending'

/**
 * Halaman yang dibaca per hari di perangkat ini (§5.2 docs/rancangan-pencapaian.md): `waiting` belum
 * sampai di server, `sent` sudah. `sent` hari ini tetap disimpan, supaya yang dibaca ulang hari ini
 * tidak dihitung lagi; yang dari hari lain sampai jawaban pencapaian memuatnya.
 */
export interface Pages {
  waiting: number[]
  sent: number[]
}
/** Per hari ("2026-12-26"), lalu per buku. */
export type Days = Record<string, Record<string, Pages>>

/** Yang sudah sampai di server sebelum jawaban pencapaian diminta: jawaban itu pasti memuatnya. */
export type Covered = Record<string, Record<string, number[]>>

/** Satu hari dan satu buku. */
export interface ReadPages {
  day: string
  book: number
  pages: number[]
}

/** Yang tidak bisa disimpan, karena penyimpanannya penuh atau diblokir: bertahan selama tab ini terbuka. */
export const memory = new Map<number, Days>()

export const union = (a: readonly number[], b: readonly number[]) =>
  [...new Set([...a, ...b])].sort((x, y) => x - y)
export const without = (a: readonly number[], b: readonly number[]) => a.filter((page) => !b.includes(page))

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null
export const asPages = (value: unknown) =>
  Array.isArray(value) ? value.filter((page): page is number => Number.isInteger(page) && page > 0) : []

export function add(days: Days, day: string, book: string, { waiting, sent }: Pages): void {
  const books = (days[day] ??= {})
  const old = books[book] ?? { waiting: [], sent: [] }
  books[book] = { waiting: union(old.waiting, waiting), sent: union(old.sent, sent) }
}

/** Yang rusak dilewati: satu entri tidak boleh menahan yang lain. */
export function load(user: number): Days {
  let stored: unknown = null
  try {
    stored = JSON.parse(localStorage.getItem(readKey(user)) ?? 'null')
  } catch {
    // Rusak atau diblokir.
  }
  const days: Days = {}
  for (const source of [stored, memory.get(user)]) {
    if (!isObject(source)) continue
    for (const [day, books] of Object.entries(source)) {
      if (!/^\d{4}-\d\d-\d\d$/.test(day) || !isObject(books)) continue
      for (const [book, pages] of Object.entries(books)) {
        if (!/^[1-9]\d*$/.test(book) || !isObject(pages)) continue
        add(days, day, book, { waiting: asPages(pages.waiting), sent: asPages(pages.sent) })
      }
    }
  }
  return days
}

/** Yang belum sampai di server, dari hari yang paling lama. */
export const waitingReads = (user: number): ReadPages[] =>
  Object.entries(load(user))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([day, books]) =>
      Object.entries(books)
        .filter(([, { waiting }]) => waiting.length > 0)
        .map(([book, { waiting }]) => ({ day, book: Number(book), pages: waiting })),
    )
