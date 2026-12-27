type Ask = () => Promise<boolean>

const guards = new Set<Ask>()

/**
 * Dipasang selama ada yang hilang atau berhenti bila sesinya berakhir, mis. ketikan yang belum
 * tersimpan. Mengembalikan fungsi untuk melepasnya.
 */
export function guardLogout(guard: Ask): () => void {
  guards.add(guard)
  return () => void guards.delete(guard)
}

/** Ada yang belum selesai: jangan memuat ulang halaman. */
export const hasLogoutGuards = () => guards.size > 0

/** Ditanyakan sebelum sesi diakhiri: sesudahnya, ketikan itu tidak bisa disimpan lagi. */
export async function mayLogOut(): Promise<boolean> {
  // Satu per satu: formulir dan unggahan bisa sama-sama belum selesai.
  for (const ask of [...guards]) if (!(await ask())) return false
  return true
}
