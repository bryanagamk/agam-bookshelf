import type { Book } from '@/features/book/book'
import { COVER_URLS } from './sampul-seri'

/** Data contoh untuk rancangan Beranda (AB-058, AB-059, AB-060). Semua judul dan nama rekaan. */
const JURU_PETA = 'Juru Peta Selat'
const GANG = 'Detektif Gang Kenanga'
const HALAMAN = 'Sains dari Halaman'

/** `added`: hari di bulan Desember 2026. `page` 0 = belum dibuka. */
function book(
  id: number,
  title: string,
  author: string,
  [series, series_index]: [string, number] | [null, null],
  page_count: number,
  page: number,
  added: number,
): Book {
  const time = `2026-12-${String(added).padStart(2, '0')}T08:00:00Z`
  return {
    id,
    title,
    authors: [author],
    tags: [],
    series,
    series_index,
    language: 'id',
    published_year: 2024,
    page_count,
    download_allowed: false,
    cover_url: COVER_URLS[id]!,
    progress: page
      ? {
          book_id: id,
          page,
          percentage: (page / page_count) * 100,
          status: page >= page_count ? 'finished' : 'reading',
          client_updated_at: time,
          updated_at: time,
        }
      : null,
    created_at: time,
    updated_at: time,
  }
}

const ARGA = 'Arga Wicaksana'
const SEKAR = 'Sekar Maheswari'
const TIRTA = 'Tirta Lesmana'

export const BOOKS: Book[] = [
  book(1, 'Peta yang Basah', ARGA, [JURU_PETA, 1], 232, 232, 2),
  book(2, 'Kompas Tanpa Utara', ARGA, [JURU_PETA, 2], 248, 248, 2),
  book(3, 'Pulau di Luar Garis', ARGA, [JURU_PETA, 3], 262, 262, 3),
  book(4, 'Mercu di Ujung Karang', ARGA, [JURU_PETA, 4], 280, 0, 19),
  book(5, 'Sepeda yang Hilang', SEKAR, [GANG, 1], 196, 196, 5),
  book(6, 'Surat Tanpa Perangko', SEKAR, [GANG, 2], 214, 86, 5),
  book(7, 'Rumah Nomor Tujuh', SEKAR, [GANG, 3], 220, 0, 22),
  book(8, 'Mengapa Hujan Turun', TIRTA, [HALAMAN, 1], 96, 0, 14),
  book(9, 'Rahasia di Balik Akar', TIRTA, [HALAMAN, 2], 104, 0, 14),
  book(10, 'Membaca Langit Malam', TIRTA, [HALAMAN, 3], 112, 0, 23),
  book(11, 'Dapur Pesisir', 'Laksmi Danuarta', [null, null], 168, 0, 24),
  book(12, 'Menabung Berdua', 'Bimo & Ayu Prakasa', [null, null], 144, 0, 17),
  book(13, 'Kereta Paling Pagi', 'Nara Puspitasari', [null, null], 188, 58, 9),
]
/** Perpustakaan yang sama bagi pengguna yang belum membuka satu buku pun. */
export const UNREAD: Book[] = BOOKS.map((item) => ({ ...item, progress: null }))
export const byId = (id: number, from = BOOKS) => from.find((item) => item.id === id)!

export const CURRENT = byId(6)
export const OTHER = byId(13)
/** Seri dengan buku yang sudah selesai dan buku berikutnya belum dibuka. */
export const NEXT_IN_SERIES = byId(4)
/** Ditawarkan setelah `CURRENT` selesai. */
export const AFTER_CURRENT = byId(7)
export const SAVED = [CURRENT.id, OTHER.id, NEXT_IN_SERIES.id]

/** `CURRENT` pada halaman lain, untuk keadaan target tercapai dan buku selesai. */
export const currentAt = (page: number): Book => ({
  ...CURRENT,
  progress: {
    ...CURRENT.progress!,
    page,
    percentage: (page / CURRENT.page_count) * 100,
    status: page >= CURRENT.page_count ? 'finished' : 'reading',
  },
})

export interface Series {
  name: string
  /** Menurut nomornya. */
  books: Book[]
  finished: number
}

export const seriesOf = (books: Book[]): Series[] =>
  [JURU_PETA, GANG, HALAMAN].map((name) => {
    const inside = books.filter((item) => item.series === name)
    return {
      name,
      books: inside,
      finished: inside.filter((item) => item.progress?.status === 'finished').length,
    }
  })

export const newest = (books: Book[]) =>
  [...books].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 6)

export type Day = 'read' | 'rest' | 'today' | 'ahead'
export interface Reading {
  /** Halaman hari ini. */
  pages: number
  goal: number
  /** Hari. */
  streak: number
  longest: number
  /** Senin sampai Minggu. `today`: hari ini dan belum membaca. */
  week: Day[]
  /** Letak hari ini di `week`. */
  today: number
}

export const READING: Reading = {
  pages: 12,
  goal: 20,
  streak: 12,
  longest: 21,
  week: ['read', 'read', 'rest', 'read', 'read', 'read', 'ahead'],
  today: 5,
}
export const NEW_READER: Reading = {
  pages: 0,
  goal: 20,
  streak: 0,
  longest: 0,
  week: ['ahead', 'ahead', 'ahead', 'ahead', 'ahead', 'today', 'ahead'],
  today: 5,
}

/** Yang harus dilakukan sekarang, bukan sekadar angkanya. */
export function goalHint({ pages, goal }: Reading, book?: Book): string {
  if (pages >= goal) return `${pages} halaman sudah Anda baca.`
  if (!book?.progress) return 'Satu halaman saja sudah terhitung.'
  return `${goal - pages} lagi, sampai halaman ${book.progress.page + goal - pages} di ${book.title}.`
}

export interface Badge {
  id: string
  value: string
  unit: string
  name: string
  /** 0 sampai 1; 1 = sudah didapat. */
  progress: number
  /** Tanggal didapat, atau sisanya. */
  detail: string
}

export const BADGES: Badge[] = [
  { id: 'buku', value: '1', unit: 'buku', name: 'Buku pertama', progress: 1, detail: '4 Des 2026' },
  { id: '7', value: '7', unit: 'hari', name: 'Runtut 7 hari', progress: 1, detail: '20 Des 2026' },
  { id: '1000', value: '1.000', unit: 'halaman', name: '1.000 halaman', progress: 1, detail: '23 Des 2026' },
  { id: 'seri', value: '1', unit: 'seri', name: 'Satu seri tamat', progress: 3 / 4, detail: '1 buku lagi' },
  { id: '30', value: '30', unit: 'hari', name: 'Runtut 30 hari', progress: 12 / 30, detail: '18 hari lagi' },
  { id: '100', value: '100', unit: 'hari', name: 'Runtut 100 hari', progress: 12 / 100, detail: '88 hari lagi' },
]
export const NEXT_BADGE = BADGES[3]!
export const FIRST_BADGE: Badge = { ...BADGES[0]!, progress: 0, detail: '1 buku lagi' }

export const paths = {
  home: '/_desain/beranda',
  achievements: '/_desain/beranda/pencapaian',
  catalog: '/_desain/katalog-seri',
  series: (name: string) => `/_desain/katalog-seri?seri=${encodeURIComponent(name)}`,
  reader: '/_desain/reader',
}
