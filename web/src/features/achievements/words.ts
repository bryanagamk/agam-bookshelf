import type { Book } from '@/features/book/book'
import { formatDate } from '@/lib/format-date'
import type { Achievements } from './streak'

export type Badge = Achievements['badges'][number]

const number = new Intl.NumberFormat('id')

/** `left`: satuan dari sisanya. */
const BADGES: Record<Badge['id'], { value: string; unit: string; name: string; left: string }> = {
  first_book: { value: '1', unit: 'buku', name: 'Buku pertama', left: 'buku' },
  streak_7: { value: '7', unit: 'hari', name: 'Runtut 7 hari', left: 'hari' },
  pages_1000: {
    value: '1.000',
    unit: 'halaman',
    name: '1.000 halaman',
    left: 'halaman',
  },
  series: { value: '1', unit: 'seri', name: 'Satu seri tamat', left: 'buku' },
  streak_30: {
    value: '30',
    unit: 'hari',
    name: 'Runtut 30 hari',
    left: 'hari',
  },
  streak_100: {
    value: '100',
    unit: 'hari',
    name: 'Runtut 100 hari',
    left: 'hari',
  },
}

export const isKnownBadge = (id: string) => Object.hasOwn(BADGES, id)

export const badgeWords = (id: Badge['id']) => BADGES[id]

/** Tanggal didapat, atau sisanya. Kosong bila belum ada seri yang bisa ditamatkan. */
export function badgeDetail({ id, earned_on, current, target }: Badge): string {
  if (earned_on) return formatDate(`${earned_on}T00:00`)
  return target === null ? '' : `${number.format(target - current)} ${BADGES[id].left} lagi`
}

/** 0 sampai 1. */
export const badgeProgress = ({ earned_on, current, target }: Badge) =>
  earned_on ? 1 : target ? Math.min(1, current / target) : 0

export const nextBadge = ({ badges, next_badge }: Achievements) =>
  badges.find(({ id }) => id === next_badge)

export const goalTitle = ({ pages_today: pages, goal }: Achievements) =>
  pages >= goal ? 'Target hari ini tercapai' : `${pages} dari ${goal} halaman hari ini`

/** Yang harus dilakukan sekarang, bukan sekadar angkanya. `book`: yang sedang dibaca. */
export function goalHint(
  { pages_today: pages, goal }: Achievements,
  book: Book | undefined,
  isOffline: boolean,
): string {
  if (pages >= goal) return `${number.format(pages)} halaman sudah Anda baca.`
  const left = `${goal - pages} lagi`
  if (isOffline) return `${left}. Bacaan offline tetap dihitung.`
  if (!book?.progress) return pages === 0 ? 'Satu halaman saja sudah terhitung.' : `${left}.`
  const page = book.progress.page + goal - pages
  return page > book.page_count ? `${left}.` : `${left}, sampai halaman ${page} di ${book.title}.`
}
