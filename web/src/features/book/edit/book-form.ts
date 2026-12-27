import type { components } from '@/api/schema'
import { lengthOf } from '@/features/auth/account-fields'
import { UNKNOWN_LANGUAGE } from '../language'
import type { BookDetail } from '../queries'

export type BookUpdate = components['schemas']['BookUpdate']

/** Isian formulir. Angka disimpan sebagai teks, persis seperti yang diketik. */
export interface BookValues {
  title: string
  authors: string[]
  series: string
  series_index: string
  publisher: string
  published_year: string
  language: string
  isbn: string
  tags: string[]
  description: string
  is_private: boolean
}
export type FieldName = keyof BookValues
export type FieldErrors = Partial<Record<FieldName, string>>

const numberText = (value: number | null) => (value === null ? '' : String(value).replace('.', ','))

export const toValues = (book: BookDetail): BookValues => ({
  title: book.title,
  authors: book.authors,
  series: book.series ?? '',
  series_index: numberText(book.series_index),
  publisher: book.publisher,
  published_year: numberText(book.published_year),
  language: book.language || UNKNOWN_LANGUAGE,
  isbn: book.isbn,
  tags: book.tags,
  description: book.description,
  is_private: book.is_private,
})

const parseNumber = (text: string) =>
  text.trim() === '' ? null : Number(text.trim().replace(',', '.'))
const plainIsbn = (text: string) => text.replace(/[\s\p{Pd}]/gu, '').toUpperCase()

/** Hanya yang berubah, supaya perubahan admin lain pada isian lain tidak tertimpa. */
export function changesOf(before: BookValues, now: BookValues): BookUpdate {
  const changes: BookUpdate = {}
  for (const name of ['title', 'publisher', 'description'] as const) {
    if (now[name].trim() !== before[name].trim()) changes[name] = now[name].trim()
  }
  for (const name of ['authors', 'tags'] as const) {
    if (JSON.stringify(now[name]) !== JSON.stringify(before[name])) changes[name] = now[name]
  }
  if (now.is_private !== before.is_private) changes.is_private = now.is_private
  if (now.language !== before.language) changes.language = now.language
  if (plainIsbn(now.isbn) !== plainIsbn(before.isbn)) changes.isbn = plainIsbn(now.isbn)
  const year = parseNumber(now.published_year)
  if (year !== parseNumber(before.published_year)) changes.published_year = year
  const series = now.series.trim()
  if (series !== before.series.trim()) changes.series = series || null
  // Tanpa seri, server sendiri yang menghapus nomornya.
  const index = parseNumber(now.series_index)
  if (series && index !== parseNumber(before.series_index)) {
    changes.series_index = index
    // Nomor tanpa seri ditolak server, dan admin lain bisa sudah menghapus serinya.
    if (index !== null) changes.series = series
  }
  return changes
}

/** Menambahkan satu nama yang diketik; yang kosong atau sudah ada diabaikan. */
export function addName(names: string[], text: string): string[] {
  const name = text.trim().replace(/\s+/g, ' ').normalize('NFC')
  return name && !names.includes(name) ? [...names, name] : names
}

const LIMITS = { title: 500, series: 200, publisher: 200, description: 10_000 }
const LISTS = {
  authors: { items: 20, length: 200, what: 'penulis' },
  tags: { items: 30, length: 50, what: 'tag' },
}

/**
 * Batas dari `BookUpdate` di api/components/schemas/books.yaml. Formatnya sedikit lebih ketat, jadi
 * yang sama dengan `before` (yang tersimpan) tidak ditolak: isian itu juga tidak dikirim.
 */
export function check(values: BookValues, before?: BookValues): FieldErrors {
  const errors: FieldErrors = {}
  for (const name of ['title', 'series', 'publisher', 'description'] as const) {
    if (lengthOf(values[name].trim()) > LIMITS[name])
      errors[name] = `Paling panjang ${LIMITS[name].toLocaleString('id')} karakter.`
  }
  if (!values.title.trim()) errors.title = 'Judul harus diisi.'
  for (const name of ['authors', 'tags'] as const) {
    const { items, length, what } = LISTS[name]
    if (values[name].length > items) errors[name] = `Paling banyak ${items} ${what}.`
    else if (values[name].some((item) => lengthOf(item) > length))
      errors[name] = `Setiap ${what} paling panjang ${length} karakter.`
  }
  if (!/^(\d{9}[\dX]|\d{13}|)$/.test(plainIsbn(values.isbn)))
    errors.isbn = 'ISBN terdiri dari 10 atau 13 angka.'
  const year = values.published_year.trim()
  if (year && (!/^\d{1,4}$/.test(year) || Number(year) > 2100))
    errors.published_year = 'Tulis tahunnya saja, mis. 1998.'
  if (values.series.trim() && !/^(\d{1,6}([.,]\d{1,3})?|)$/.test(values.series_index.trim()))
    errors.series_index = 'Tulis angka, mis. 2 atau 2,5.'
  for (const name of Object.keys(errors) as FieldName[]) {
    if (JSON.stringify(values[name]) === JSON.stringify(before?.[name])) delete errors[name]
  }
  return errors
}
