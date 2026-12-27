import type { components } from '@/api/schema'

export type Book = components['schemas']['Book']

export const READING_STATUS: Record<components['schemas']['ReadingStatus'], string> = {
  unread: 'Belum dibaca',
  reading: 'Sedang dibaca',
  finished: 'Selesai',
}

/** Persen untuk ditampilkan: buku yang sedang dibaca tidak pernah tertulis 0% atau 100%. */
export function shownPercent(progress: { percentage: number; status: string }): number {
  const rounded = Math.round(progress.percentage)
  return progress.status === 'reading' ? Math.min(99, Math.max(1, rounded)) : rounded
}

/** Nomor dalam serinya, mis. `#2` atau `#1,5`; kosong bila tidak ada. */
export const seriesNumber = ({ series_index }: Pick<Book, 'series_index'>) =>
  series_index === null ? '' : `#${String(series_index).replace('.', ',')}`

export const bookPath = (id: number) => `/books/${id}`
export const editPath = (id: number) => `/books/${id}/edit`
export const readerPath = (id: number) => `/read/${id}`
