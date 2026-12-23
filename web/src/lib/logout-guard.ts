type Ask = () => Promise<boolean>

let ask: Ask | null = null

/** Dipasang halaman yang punya ketikan belum tersimpan. Mengembalikan fungsi untuk melepasnya. */
export function guardLogout(guard: Ask): () => void {
  ask = guard
  return () => {
    if (ask === guard) ask = null
  }
}

/** Ditanyakan sebelum sesi diakhiri: sesudahnya, ketikan itu tidak bisa disimpan lagi. */
export const mayLogOut: Ask = () => (ask ? ask() : Promise.resolve(true))
