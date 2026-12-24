import {
  HIGHLIGHT_COLORS,
  type HighlightColor,
} from '@/features/annotations/engine/color'
import { Q_MAX } from '@/features/catalog/catalog-params'

export type AnnotationType = 'highlight' | 'note'

/** Isi URL halaman Anotasi, sekaligus filter untuk server. */
export interface AnnotationParams {
  q?: string
  /** Catatan berarti semua yang bertulisan: catatan halaman dan highlight yang diberi catatan. */
  type?: AnnotationType
  color?: HighlightColor
}
export type AnnotationFilter = 'type' | 'color'

export const FILTERS: readonly AnnotationFilter[] = ['type', 'color']
export const NO_FILTERS = { type: undefined, color: undefined }
export const TYPES: readonly { value: AnnotationType; label: string }[] = [
  { value: 'highlight', label: 'Highlight' },
  { value: 'note', label: 'Catatan' },
]

/** Yang tidak dikenal diabaikan, supaya tautan lama atau salah ketik tidak menjadi halaman error. */
export function readParams(search: URLSearchParams): AnnotationParams {
  const params: AnnotationParams = {}
  const q = search.get('q')?.slice(0, Q_MAX).trim()
  if (q) params.q = q
  const type = TYPES.find(({ value }) => value === search.get('type'))
  if (type) params.type = type.value
  const color = HIGHLIGHT_COLORS.find(({ id }) => id === search.get('color'))
  if (color) params.color = color.id
  return params
}

export function writeParams(params: AnnotationParams): URLSearchParams {
  const search = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) if (value) search.set(name, value)
  return search
}

export const annotationsPath = '/annotations'
export const bookAnnotationsPath = (bookId: number) => `${annotationsPath}/${bookId}`

/** Server hanya mencari kata; tanda baca saja tidak pernah menemukan apa pun. */
export const hasWords = (q: string) => /[\p{L}\p{N}]/u.test(q)
