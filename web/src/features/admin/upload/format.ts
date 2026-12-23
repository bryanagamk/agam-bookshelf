const MB = 1024 ** 2
const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 })

const inUnit = (bytes: number, unit: number) =>
  number.format(bytes / unit >= 100 ? Math.round(bytes / unit) : bytes / unit)
const unitOf = (bytes: number) =>
  bytes >= 1024 * MB ? { name: 'GB', size: 1024 * MB } : bytes >= MB ? { name: 'MB', size: MB } : { name: 'KB', size: 1024 }

export function formatBytes(bytes: number): string {
  const unit = unitOf(bytes)
  return `${inUnit(bytes, unit.size)} ${unit.name}`
}

/** "12,4 dari 40 MB", dalam satuan yang sama. */
export function formatLoaded(loaded: number, total: number): string {
  return `${inUnit(loaded, unitOf(total).size)} dari ${formatBytes(total)}`
}

/** 100% baru setelah semuanya terkirim. */
export const percentOf = (loaded: number, total: number) =>
  total > 0 ? Math.floor((loaded / total) * 100) : 0
