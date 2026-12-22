import { MAX_ZOOM, MIN_ZOOM, type Zoom } from './layout'

export const READER_THEMES = ['light', 'sepia', 'dark'] as const
export type ReaderTheme = (typeof READER_THEMES)[number]

export interface ReaderPreferences {
  zoom: Zoom
  theme: ReaderTheme
}

export const PREFERENCES_KEY = 'agam.reader.preferences'
export const DEFAULT_PREFERENCES: ReaderPreferences = { zoom: 'fit-width', theme: 'light' }

function isZoom(value: unknown): value is Zoom {
  return (
    value === 'fit-width' ||
    value === 'fit-page' ||
    (typeof value === 'number' && value >= MIN_ZOOM && value <= MAX_ZOOM)
  )
}

/** Never throws: blocked storage, broken JSON or out-of-range fields fall back to the defaults. */
export function loadPreferences(): ReaderPreferences {
  let stored: unknown = null
  try {
    stored = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? 'null')
  } catch {
    // Unreadable value: use the defaults.
  }
  const { zoom, theme } = (
    typeof stored === 'object' && stored !== null ? stored : {}
  ) as Partial<Record<keyof ReaderPreferences, unknown>>
  return {
    zoom: isZoom(zoom) ? zoom : DEFAULT_PREFERENCES.zoom,
    theme: READER_THEMES.find((name) => name === theme) ?? DEFAULT_PREFERENCES.theme,
  }
}

export function savePreferences(preferences: ReaderPreferences): void {
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences))
  } catch {
    // Private mode or full storage: the choice still applies to this session.
  }
}
