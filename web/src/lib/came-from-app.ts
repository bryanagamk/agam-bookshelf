/** `state` untuk tautan ke halaman yang punya `BackLink`. */
export const fromApp = { fromApp: true }

/**
 * Sama, bila asalnya bukan halaman yang biasa. Hanya alamatnya: riwayat browser bertahan setelah
 * ganti akun, jadi nama (mis. rak privat) dicari lagi oleh halaman tujuan.
 */
export const openedFrom = (path: string) => ({ ...fromApp, from: path })

export function cameFromApp(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'fromApp' in state
}

export const originOf = (state: unknown): string | undefined =>
  cameFromApp(state) ? (state as { from?: string }).from : undefined
