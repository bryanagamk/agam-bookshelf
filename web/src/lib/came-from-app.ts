/** `state` untuk tautan ke halaman yang punya `BackLink`. */
export const fromApp = { fromApp: true }

export function cameFromApp(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'fromApp' in state
}
