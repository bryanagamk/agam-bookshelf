import { useSyncExternalStore } from 'react'
import { useCurrentUser } from './current-user'

/** Berisi id user yang menutup sarannya. Login berikutnya menghapusnya (mis. setelah di-reset admin). */
const STORAGE_KEY = 'agam.password-suggestion'
const listeners = new Set<() => void>()
let dismissedBy = readStored()

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function set(next: string | null): void {
  dismissedBy = next
  try {
    if (next === null) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // Penyimpanan diblokir: saran tetap tertutup sampai halaman dimuat ulang.
  }
  listeners.forEach((notify) => notify())
}

export const dismissPasswordSuggestion = (userId: number) => set(String(userId))
export const resetPasswordSuggestion = () => set(null)

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

/** User yang masih memakai kata sandi buatan admin dan belum menutup sarannya (PRD D27). */
export function usePasswordSuggestion() {
  const { data: user } = useCurrentUser()
  const dismissed = useSyncExternalStore(subscribe, () => dismissedBy)
  return user?.password_change_suggested && dismissed !== String(user.id) ? user : null
}
