const MAX_WORDS = 4
const MAX_LENGTH = 40

/** Yang sulit atau tidak mungkin diketik persis: spasi ganda, kutip miring, tanda hubung panjang. */
const simplify = (text: string) =>
  text
    .normalize('NFC')
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/[“”„‟«»″]/g, '"')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/** Yang harus diketik untuk menghapus buku: judulnya, atau beberapa kata pertamanya bila panjang. */
export function titleToType(title: string): string {
  const words = title.trim().split(/\s+/)
  const start = words.slice(0, words.length > MAX_WORDS + 1 ? MAX_WORDS : undefined).join(' ')
  const letters = [...start]
  if (letters.length <= MAX_LENGTH) return start.replace(/[\s,;:–—-]+$/, '') || start
  const cut = letters.slice(0, MAX_LENGTH).join('')
  return cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : letters.slice(0, 12).join('')
}

/** Mengetik lebih banyak, sampai judul lengkapnya, juga boleh. */
export function matchesTitle(typed: string, title: string): boolean {
  const text = simplify(typed)
  return text.startsWith(simplify(titleToType(title))) && simplify(title).startsWith(text)
}
