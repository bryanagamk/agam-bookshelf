import type { components } from '@/api/schema'

export type HighlightColor = components['schemas']['HighlightColor']

export const HIGHLIGHT_COLORS: readonly { id: HighlightColor; label: string }[] = [
  { id: 'yellow', label: 'Kuning' },
  { id: 'green', label: 'Hijau' },
  { id: 'blue', label: 'Biru' },
  { id: 'red', label: 'Merah' },
]

const COLOR_KEY = 'agam.reader.highlight-color'

/** The colour used last (D30); yellow the first time and where storage is blocked. */
export function loadLastColor(): HighlightColor {
  try {
    const stored = localStorage.getItem(COLOR_KEY)
    return HIGHLIGHT_COLORS.find(({ id }) => id === stored)?.id ?? 'yellow'
  } catch {
    return 'yellow'
  }
}

export function saveLastColor(color: HighlightColor): void {
  try {
    localStorage.setItem(COLOR_KEY, color)
  } catch {
    // Private mode or full storage: the colour just is not remembered.
  }
}
