const number = new Intl.NumberFormat('id', { maximumFractionDigits: 1 })
const KB = 1024

export const count = (value: number) => number.format(value)

export const fileSize = (bytes: number) =>
  bytes < KB * KB
    ? `${number.format(Math.max(1, Math.round(bytes / KB)))} KB`
    : `${number.format(bytes / KB / KB)} MB`

const day = new Intl.DateTimeFormat('id', { dateStyle: 'long' })

/** Dari berkas, jadi bisa berisi apa saja. */
export function date(text: string | null): string | null {
  const time = Date.parse(text ?? '')
  return Number.isNaN(time) ? null : day.format(time)
}
