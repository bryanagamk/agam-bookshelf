const number = new Intl.NumberFormat('id', { maximumFractionDigits: 1 })

const MB = 1024 * 1024

/** Seperti "Ukuran PDF" di detail buku. */
export const size = (bytes: number) =>
  bytes >= 1024 * MB
    ? `${number.format(bytes / 1024 / MB)} GB`
    : `${number.format(Math.max(0.1, bytes / MB))} MB`
