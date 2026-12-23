/** Kode BCP 47 untuk "tidak diketahui"; server tidak menerima bahasa kosong. */
export const UNKNOWN_LANGUAGE = 'und'

const COMMON_LANGUAGES = [
  'id',
  'en',
  'ar',
  'jv',
  'su',
  'ms',
  'nl',
  'de',
  'fr',
  'es',
  'ja',
  'ko',
  'zh',
]
const names = new Intl.DisplayNames('id', { type: 'language', fallback: 'none' })

/** `undefined` bila tidak diketahui atau bukan kode bahasa. */
export function languageName(code: string): string | undefined {
  if (code === UNKNOWN_LANGUAGE) return undefined
  try {
    return names.of(code)
  } catch {
    return undefined
  }
}

/** Selalu memuat `others`, juga bila tidak umum. */
export const languageOptions = (others: string[]) => [
  ...[...new Set([...COMMON_LANGUAGES, ...others])]
    .filter((code) => code !== UNKNOWN_LANGUAGE)
    .map((code) => ({ code, name: languageName(code) ?? code })),
  { code: UNKNOWN_LANGUAGE, name: 'Tidak diketahui' },
]
