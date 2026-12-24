import { languageName, UNKNOWN_LANGUAGE } from '@/features/book/language'
import type { FilterName } from './catalog-params'

/** Bahasa disimpan sebagai kode; yang lain sudah berupa nama. */
export const filterValueLabel = (name: FilterName, value: string): string => {
  if (name === 'min_rating') return `${value} ke atas`
  if (name !== 'language') return value
  return value === UNKNOWN_LANGUAGE ? 'Tidak diketahui' : (languageName(value) ?? value)
}
