import type { components } from '@/api/schema'

export type Book = components['schemas']['Book']

/** Persen untuk ditampilkan: buku yang sedang dibaca tidak pernah tertulis 0% atau 100%. */
export function shownPercent(progress: { percentage: number; status: string }): number {
  const rounded = Math.round(progress.percentage)
  return progress.status === 'reading' ? Math.min(99, Math.max(1, rounded)) : rounded
}

export const bookPath = (id: number) => `/books/${id}`
export const editPath = (id: number) => `/books/${id}/edit`
export const readerPath = (id: number) => `/read/${id}`
