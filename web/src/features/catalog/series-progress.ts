import type { Book } from '@/features/book/book'

const isReading = ({ progress }: Book) => progress?.status === 'reading'
const isFinished = ({ progress }: Book) => progress?.status === 'finished'

export interface SeriesProgress {
  total: number
  finished: number
  /** Buku untuk tombolnya; kosong bila semua sudah selesai. */
  next?: { book: Book; action: 'Lanjutkan' | 'Mulai' }
}

/**
 * `books`: seluruh isi seri menurut nomornya, yang tanpa nomor di akhir. Yang sedang dibaca
 * didahulukan (yang terakhir dibuka, bila lebih dari satu), juga bila buku sebelumnya dilewati.
 * Selain itu buku pertama yang belum dibaca.
 */
export function seriesProgress(books: Book[]): SeriesProgress {
  const [reading] = books
    .filter(isReading)
    .sort((a, b) => openedAt(b) - openedAt(a))
  const unread = books.find((book) => !isFinished(book))
  return {
    total: books.length,
    finished: books.filter(isFinished).length,
    next: reading
      ? { book: reading, action: 'Lanjutkan' }
      : unread && { book: unread, action: 'Mulai' },
  }
}

const openedAt = ({ progress }: Book) => Date.parse(progress?.client_updated_at ?? '')
