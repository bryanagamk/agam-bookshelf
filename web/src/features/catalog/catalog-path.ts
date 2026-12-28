import type { CatalogParams, FilterName } from './catalog-params'

export const catalogPath = '/catalog'

/** Katalog yang sudah difilter dengan satu nilai. */
export const catalogWith = (filter: FilterName, value: string) =>
  `${catalogPath}?${new URLSearchParams({ [filter]: value }).toString()}`

/** Yang terakhir dibaca lebih dulu. */
export const recentlyReadPath = `${catalogPath}?sort=last_read`

/** Ditulis di sini, bukan diambil dari `catalog-params.ts`: berkas ini ikut bundle awal. */
export const CATALOG_KEYS = [
  'q',
  'sort',
  'min_rating',
  'language',
  'tag',
  'author',
  'publisher',
  'series',
] as const satisfies (keyof CatalogParams)[]

/** Sampai AB-059 katalog ada di `/`: tautan lama yang memuat pencarian atau filter dipindahkan utuh. */
export function movedToCatalog({ search }: { search: string }): string | null {
  const params = new URLSearchParams(search)
  return CATALOG_KEYS.some((key) => params.has(key)) ? catalogPath + search : null
}
