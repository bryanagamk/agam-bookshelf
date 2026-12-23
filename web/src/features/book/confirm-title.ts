const MAX_LENGTH = 60
const FIRST_WORDS = 3
const LAST_WORDS = 2

/** Tanpa karakter yang tidak terlihat, yang tidak mungkin diketik. */
const visible = (text: string) =>
  text
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/[\s\u2800]+/g, ' ')
    .replace(/\p{Cc}/gu, '')
    .trim()

/** Yang sulit diketik persis: huruf besar, kutip miring, tanda hubung panjang. */
const simplify = (text: string) =>
  visible(text)
    .normalize('NFC')
    .replace(/[“”„‟«»″]/g, '"')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/…/g, '...')
    .toLowerCase()

/** Angka biasa atau Romawi, mis. nomor jilid. Huruf kecil tidak dihitung: "di" juga angka Romawi. */
const isNumber = (word: string) => /\p{N}/u.test(word) || /^\W*[IVXLCDM]+\W*$/.test(word)

const isVolume = (word: string) => /^\W*(jilid|volume|vol|bagian|buku|edisi)\W*$/i.test(word)

/**
 * Yang harus diketik untuk menghapus buku: judulnya. Judul panjang diringkas menjadi awal, akhir,
 * dan semua yang membedakan antarjilid: angka beserta kata sebelumnya, dan "Jilid Tiga".
 */
export function titleToType(title: string): string {
  const text = visible(title)
  if (!text) return 'hapus'
  if ([...text].length <= MAX_LENGTH) return text
  const words = text.split(' ')
  return words
    .filter(
      (word, index) =>
        index < FIRST_WORDS ||
        index >= words.length - LAST_WORDS ||
        isNumber(word) ||
        isNumber(words[index + 1] ?? '') ||
        isVolume(word) ||
        isVolume(words[index - 1] ?? ''),
    )
    .join(' ')
}

/** Mengetik judul lengkapnya juga boleh. */
export function matchesTitle(typed: string, title: string): boolean {
  const text = simplify(typed)
  return text !== '' && [titleToType(title), title].some((accepted) => simplify(accepted) === text)
}
