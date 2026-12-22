export type ToastTone = 'success' | 'info' | 'error'

export interface ToastItem {
  id: number
  tone: ToastTone
  message: string
}

const MAX_VISIBLE = 4

let items: readonly ToastItem[] = []
let nextId = 1
const listeners = new Set<() => void>()

function update(next: readonly ToastItem[]): void {
  items = next
  listeners.forEach((notify) => notify())
}

function show(tone: ToastTone, message: string): number {
  const id = nextId++
  update([...items, { id, tone, message }].slice(-MAX_VISIBLE))
  return id
}

/** Bisa dipanggil dari mana saja, termasuk di luar komponen (mis. `onError` mutation). */
export const toast = {
  success: (message: string) => show('success', message),
  info: (message: string) => show('info', message),
  error: (message: string) => show('error', message),
  dismiss: (id: number) => update(items.filter((item) => item.id !== id)),
}

export const toastStore = {
  get: () => items,
  subscribe(notify: () => void): () => void {
    listeners.add(notify)
    return () => listeners.delete(notify)
  },
}
