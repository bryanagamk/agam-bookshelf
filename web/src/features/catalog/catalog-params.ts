import type { components } from '@/api/schema'

export type BookSort = components['schemas']['BookSort']
export const FILTERS = ['tag', 'author', 'series'] as const
export type FilterName = (typeof FILTERS)[number]
export const FILTER_LABELS: Record<FilterName, string> = {
  tag: 'Tag',
  author: 'Penulis',
  series: 'Seri',
}

export interface CatalogParams extends Partial<Record<FilterName, string>> {
  q?: string
  /** Kosong berarti urutan bawaan server: paling cocok bila mencari, selain itu terbaru. */
  sort?: BookSort
}

/** Batas dari api/components/parameters.yaml; yang lebih panjang ditolak server dengan 422. */
export const Q_MAX = 200
/** Juga dari kontrak, dalam karakter. Nama sepanjang ini tidak ada, jadi filternya diabaikan. */
const FILTER_MAX: Record<FilterName, number> = { tag: 50, author: 200, series: 200 }
const SORTS: readonly string[] = ['relevance', 'newest', 'title', 'last_read'] satisfies BookSort[]

/** Halaman lain boleh menautkan ke `/?author=…`, `/?tag=…`, atau `/?series=…`. */
export function readParams(search: URLSearchParams): CatalogParams {
  const params: CatalogParams = {}
  const q = search.get('q')?.slice(0, Q_MAX).trim()
  if (q) params.q = q
  for (const name of FILTERS) {
    const value = search.get(name)
    if (value && [...value].length <= FILTER_MAX[name]) params[name] = value
  }
  const sort = search.get('sort')
  if (sort && SORTS.includes(sort) && (sort !== 'relevance' || q)) params.sort = sort as BookSort
  return params
}

export function writeParams(params: CatalogParams): URLSearchParams {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) if (value) search.set(name, value)
  return search
}

/** Urutan bukan saringan: mengubahnya tidak mengurangi buku yang tampil. */
export const isFiltering = ({ q, tag, author, series }: CatalogParams) =>
  Boolean(q || tag || author || series)
