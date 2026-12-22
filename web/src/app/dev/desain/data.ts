/** Data contoh untuk pratinjau desain (AB-042). Bentuknya mengikuti `Book` di openapi. */
export interface SampleBook {
  id: string
  cover: string
  title: string
  authors: string[]
  tags: string[]
  year: number
  pages: number
  /** Halaman terakhir dibaca; 0 = belum dibuka. */
  page: number
  description: string
}

const book = (
  id: string,
  title: string,
  authors: string[],
  tags: string[],
  year: number,
  pages: number,
  page: number,
  description: string,
): SampleBook => ({ id, cover: id, title, authors, tags, year, pages, page, description })

/** Satu-satunya buku yang isinya benar-benar ada di pratinjau. */
export const READABLE_ID = 'muson'

/** Urutan: terakhir dibaca, lalu terbaru ditambahkan. */
export const BOOKS: SampleBook[] = [
  book(
    'muson',
    'Angin Muson dan Kota Pelabuhan',
    ['Ratna Wulandari'],
    ['Sejarah', 'Esai'],
    2024,
    26,
    11,
    'Catatan tentang sebuah kota yang hidup mengikuti arah angin: kapal yang berangkat pada satu musim dan pulang pada musim berikutnya, orang-orang yang menunggu, dan apa yang tersisa setelah mesin uap datang.',
  ),
  book(
    'kapal',
    'Tenggelamnya Kapal van der Wijck',
    ['Hamka'],
    ['Novel', 'Klasik'],
    1938,
    236,
    164,
    'Kisah Zainuddin dan Hayati, yang cintanya terhalang adat dan garis keturunan.',
  ),
  book(
    'keuangan',
    'Pengantar Ekonomi Rumah Tangga untuk Keluarga Muda: Panduan Mengatur Anggaran, Tabungan, dan Dana Pendidikan',
    ['Nadia Prameswari', 'Bagus Hartono'],
    ['Keuangan'],
    2023,
    312,
    40,
    'Langkah kecil yang bisa dijalankan setiap bulan, dari mencatat pengeluaran sampai menyiapkan dana pendidikan.',
  ),
  book(
    'siti',
    'Sitti Nurbaya',
    ['Marah Rusli'],
    ['Novel', 'Klasik'],
    1922,
    291,
    291,
    'Roman tentang cinta Samsulbahri dan Sitti Nurbaya di Padang.',
  ),
  book(
    'kartini',
    'Habis Gelap Terbitlah Terang',
    ['R.A. Kartini'],
    ['Surat', 'Klasik'],
    1922,
    204,
    0,
    'Kumpulan surat Kartini tentang pendidikan dan kedudukan perempuan.',
  ),
  book(
    'madilog',
    'Madilog',
    ['Tan Malaka'],
    ['Filsafat'],
    1943,
    462,
    0,
    'Materialisme, dialektika, dan logika sebagai cara berpikir.',
  ),
  book(
    'layar',
    'Layar Terkembang',
    ['Sutan Takdir Alisjahbana'],
    ['Novel', 'Klasik'],
    1936,
    166,
    166,
    'Dua saudara perempuan dengan pandangan hidup yang berbeda.',
  ),
  book(
    'dapur',
    'Dapur Nenek',
    ['Keluarga Agam'],
    ['Masakan'],
    2021,
    88,
    0,
    'Resep keluarga yang dikumpulkan dari buku tulis dan ingatan.',
  ),
  book(
    'belenggu',
    'Belenggu',
    ['Armijn Pane'],
    ['Novel', 'Klasik'],
    1940,
    150,
    0,
    'Rumah tangga seorang dokter yang retak perlahan.',
  ),
  book(
    'multatuli',
    'Max Havelaar',
    ['Multatuli'],
    ['Novel', 'Sejarah'],
    1860,
    388,
    0,
    'Kritik terhadap tanam paksa di Lebak.',
  ),
  book(
    'asuhan',
    'Salah Asuhan',
    ['Abdoel Moeis'],
    ['Novel', 'Klasik'],
    1928,
    273,
    0,
    'Hanafi, pendidikan Barat, dan jarak dengan asal-usulnya.',
  ),
  book(
    'azab',
    'Azab dan Sengsara',
    ['Merari Siregar'],
    ['Novel', 'Klasik'],
    1920,
    163,
    0,
    'Kisah Mariamin dan Aminuddin di Sipirok.',
  ),
]

export const TAGS = [...new Set(BOOKS.flatMap((item) => item.tags))].sort()

export const percent = (item: SampleBook) => Math.round((item.page / item.pages) * 100)
export type Status = 'unread' | 'reading' | 'finished'
export const statusOf = (item: SampleBook): Status =>
  item.page === 0 ? 'unread' : item.page >= item.pages ? 'finished' : 'reading'

export const HIGHLIGHT_COLORS = [
  { id: 'yellow', label: 'Kuning' },
  { id: 'green', label: 'Hijau' },
  { id: 'blue', label: 'Biru' },
  { id: 'red', label: 'Merah' },
] as const
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number]['id']

/** Pecahan dari ukuran halaman, 0 sampai 1. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface SampleHighlight {
  id: string
  page: number
  text: string
  color: HighlightColor
  note: string
  /** Kosong untuk data awal: dicari dari `text` begitu halamannya siap. */
  boxes: Box[]
}

export const HIGHLIGHTS: SampleHighlight[] = [
  {
    id: 'a',
    page: 8,
    color: 'yellow',
    boxes: [],
    note: '',
    text: 'Angin yang setia membawamu pelan, tetapi sampai.',
  },
  {
    id: 'b',
    page: 9,
    color: 'green',
    boxes: [],
    note: 'Definisi kota yang paling saya suka sejauh ini.',
    text: 'Sebuah kota, pada mulanya, hanyalah sekumpulan orang yang tidak bisa segera pulang.',
  },
  {
    id: 'c',
    page: 11,
    color: 'blue',
    boxes: [],
    note: 'Tanyakan ke Ayah: masih begini di kampung?',
    text: 'Waktu terbaik adalah tengah musim',
  },
]
export const BOOKMARKS = [4, 11]

/** Diganti oleh versi satu file, yang tidak punya server dan memasang katalog di `/`. */
export const preview = {
  home: '/_desain/katalog',
  pdf: '/mock-assets/contoh-buku.pdf',
  /** null: tempat pratinjau dibuka tidak mengizinkan unduhan. */
  download: '/mock-assets/contoh-buku.pdf' as string | null,
}
export const bookPath = (id: string) => `/_desain/buku/${id}`
export const readerPath = (page?: number) => `/_desain/reader${page ? `?hlm=${page}` : ''}`
