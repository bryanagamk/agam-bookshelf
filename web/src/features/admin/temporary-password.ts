/** Tanpa huruf dan angka yang mudah tertukar saat didiktekan (i, l, o, 0, 1). */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

/** Mis. `hk4m-7rwp-x9ct`: mudah disalin dengan tangan, kira-kira 59 bit acak. */
export function temporaryPassword(): string {
  const random = crypto.getRandomValues(new Uint32Array(12))
  const letters = Array.from(random, (value) => ALPHABET[value % ALPHABET.length])
  return [0, 4, 8].map((start) => letters.slice(start, start + 4).join('')).join('-')
}
