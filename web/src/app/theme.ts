import { useSyncExternalStore } from 'react'

/**
 * Tema global aplikasi. Reader punya tema sendiri (Light/Sepia/Dark) dan TIDAK boleh memakai
 * key ini maupun mengubah `data-theme` di <html>.
 */
export const THEME_STORAGE_KEY = 'agam.theme'

export type ThemePreference = 'light' | 'dark' | 'system'

const listeners = new Set<() => void>()
let preference: ThemePreference = readStored()

function readStored(): ThemePreference {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY)
    return value === 'light' || value === 'dark' ? value : 'system'
  } catch {
    return 'system'
  }
}

function darkQuery(): MediaQueryList {
  return window.matchMedia('(prefers-color-scheme: dark)')
}

/** Sama dengan public/theme-init.js, yang menjalankannya sebelum render pertama. */
function apply(): void {
  const dark = preference === 'dark' || (preference === 'system' && darkQuery().matches)
  const root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  root.style.colorScheme = dark ? 'dark' : 'light'
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = dark ? '#181d1b' : '#fdfefd'
}

export function setThemePreference(next: ThemePreference): void {
  preference = next
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next)
  } catch {
    // Penyimpanan diblokir: tema tetap berlaku sampai halaman ditutup.
  }
  apply()
  listeners.forEach((notify) => notify())
}

/** Mengikuti perubahan tema sistem dan perubahan dari tab lain. */
export function watchTheme(): () => void {
  const media = darkQuery()
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return
    preference = readStored()
    apply()
    listeners.forEach((notify) => notify())
  }
  media.addEventListener('change', apply)
  window.addEventListener('storage', onStorage)
  apply()
  return () => {
    media.removeEventListener('change', apply)
    window.removeEventListener('storage', onStorage)
  }
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, () => preference)
}
