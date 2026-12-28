import type { components } from '@/api/schema'
import { Q_MAX } from './q-max'

export type BookSort = components['schemas']['BookSort']
/** Boleh beberapa nilai sekaligus; di layar lebar menjadi kartu di samping katalog, urut seperti ini. */
export const PANEL_FILTERS = ['language', 'tag', 'author', 'publisher'] as const
/** Nilainya nama dari server, dengan jumlah bukunya. */
export const NAME_FILTERS = [...PANEL_FILTERS, 'series'] as const
export type NameFilter = (typeof NAME_FILTERS)[number]
export const FILTERS = ['min_rating', ...NAME_FILTERS] as const
export type FilterName = (typeof FILTERS)[number]
export const FILTER_LABELS: Record<FilterName, string> = {
  min_rating: 'Rating',
  language: 'Bahasa',
  tag: 'Tag',
  author: 'Penulis',
  publisher: 'Penerbit',
  series: 'Seri',
}

export interface CatalogParams extends Partial<Record<(typeof PANEL_FILTERS)[number], string[]>> {
  q?: string
  /** Rata-rata rating minimal, salah satu dari `RATINGS`. */
  min_rating?: number
  series?: string
  /** Kosong berarti urutan bawaan, lihat `usualSort`. */
  sort?: BookSort
}

/** Dari api/components/parameters.yaml, dalam karakter. Nama sepanjang ini tidak ada, jadi filternya diabaikan. */
const FILTER_MAX: Record<NameFilter, number> = {
  language: 200,
  tag: 50,
  author: 200,
  publisher: 200,
  series: 200,
}
/** Juga dari kontrak: nilai dalam satu filter. */
export const MAX_VALUES = 20
export const RATINGS = [4, 3, 2, 1]
const SORTS: readonly string[] = [
  'relevance',
  'newest',
  'title',
  'last_read',
  'series',
] satisfies BookSort[]

/** Satu seri selalu menurut nomornya, juga saat mencari di dalamnya: hasilnya hanya menyempit. */
export const usualSort = ({ q, series }: CatalogParams): BookSort =>
  series ? 'series' : q ? 'relevance' : 'newest'

/** Untuk request: urutan bawaan sebuah seri tidak dikenal server. */
export const withSort = (params: CatalogParams): CatalogParams =>
  params.series ? { ...params, sort: params.sort ?? usualSort(params) } : params

/** Seri yang baru dibuka mulai dari nomornya, apa pun urutan sebelumnya. Urutan bawaan tidak ditulis di URL. */
export function changeParams(old: CatalogParams, change: Partial<CatalogParams>): CatalogParams {
  const opened = change.series && change.series !== old.series
  const params = { ...old, ...(opened && { sort: undefined }), ...change }
  // "Paling cocok" hanya ada selama mencari.
  const isOver = params.sort === 'relevance' && !params.q
  return isOver || params.sort === usualSort(params) ? { ...params, sort: undefined } : params
}

/** Nilai aktif satu filter; kosong bila tidak dipakai. */
export const valuesOf = (params: CatalogParams, name: FilterName): string[] =>
  [params[name] ?? []].flat().map(String)

/** Perubahan yang memasang `values`; daftar kosong melepas filternya. */
export const withValues = (name: FilterName, values: string[]): Partial<CatalogParams> =>
  name === 'min_rating'
    ? { min_rating: values[0] ? Number(values[0]) : undefined }
    : name === 'series'
      ? { series: values[0] }
      : { [name]: values.length > 0 ? values : undefined }

export const NO_FILTERS: Partial<CatalogParams> = Object.fromEntries(
  FILTERS.map((name) => [name, undefined]),
)

/** Halaman lain boleh menautkan ke `/catalog?author=…`, `?tag=…`, dan seterusnya. */
export function readParams(search: URLSearchParams): CatalogParams {
  const params: CatalogParams = {}
  const q = search.get('q')?.slice(0, Q_MAX).trim()
  if (q) params.q = q
  const rating = Number(search.get('min_rating'))
  if (RATINGS.includes(rating)) params.min_rating = rating
  for (const name of NAME_FILTERS) {
    const values = search
      .getAll(name)
      .filter((value) => value !== '' && [...value].length <= FILTER_MAX[name])
    if (values.length > 0)
      Object.assign(params, withValues(name, [...new Set(values)].slice(0, MAX_VALUES)))
  }
  const sort = search.get('sort')
  if (sort && SORTS.includes(sort) && (sort !== 'relevance' || q)) params.sort = sort as BookSort
  return params
}

export function writeParams(params: CatalogParams): URLSearchParams {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params))
    for (const item of [value ?? []].flat()) if (item) search.append(name, String(item))
  return search
}

/** Urutan bukan saringan: mengubahnya tidak mengurangi buku yang tampil. */
export const isFiltering = (params: CatalogParams) =>
  Boolean(params.q || FILTERS.some((name) => params[name]))
