interface Origin {
  to: string
  label: string
}

/** `state` untuk tautan ke halaman yang punya `BackLink`, dari halaman yang disebut di sana. */
export const fromApp = { fromApp: true }

/** Sama, dari halaman lain: `BackLink` memakai alamat dan nama ini. */
export const openedFrom = (to: string, label: string) => ({ ...fromApp, from: { to, label } })

export function cameFromApp(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'fromApp' in state
}

export const originOf = (state: unknown): Origin | undefined =>
  cameFromApp(state) ? (state as { from?: Origin }).from : undefined
