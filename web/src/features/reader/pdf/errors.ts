import { HttpError } from './source'

export type ReaderErrorCode = 'invalid' | 'not_found' | 'unauthorized' | 'network' | 'unknown'

export interface ReaderError {
  code: ReaderErrorCode
  /** HTTP status, when the server answered with an error. */
  status?: number
  cause: unknown
}

const NETWORK_MESSAGE = /failed to fetch|networkerror|load failed|network ?error|dynamically imported module|importing a module/i

/** Classifies by `name`, because pdf.js errors lose their class when they cross the worker. */
export function toReaderError(cause: unknown): ReaderError {
  const error = (typeof cause === 'object' && cause !== null ? cause : {}) as {
    name?: string
    message?: string
  }
  if (error.name === 'InvalidPDFException') return { code: 'invalid', cause }
  if (cause instanceof HttpError) {
    const { status } = cause
    if (status === 401 || status === 403) return { code: 'unauthorized', status, cause }
    // We always ask for the first bytes, so an unsatisfiable range means the file is empty.
    if (status === 416) return { code: 'invalid', status, cause }
    if (status === 404 || status === 410) return { code: 'not_found', status, cause }
    return { code: 'network', status, cause }
  }
  if (NETWORK_MESSAGE.test(error.message ?? '')) return { code: 'network', cause }
  return { code: 'unknown', cause }
}

export const READER_ERROR_TEXT: Record<ReaderErrorCode, { title: string; description: string }> = {
  invalid: {
    title: 'Berkas PDF tidak bisa dibaca',
    description: 'Berkas ini rusak atau bukan PDF yang valid.',
  },
  not_found: {
    title: 'Berkas PDF tidak ditemukan',
    description: 'Buku ini mungkin sudah dihapus atau berkasnya belum tersedia.',
  },
  unauthorized: {
    title: 'Akses ke berkas ditolak',
    description: 'Sesi atau tautan berkas mungkin sudah berakhir. Muat ulang, atau masuk kembali.',
  },
  network: {
    title: 'Gagal memuat PDF',
    description: 'Periksa koneksi internet Anda, lalu coba lagi.',
  },
  unknown: {
    title: 'Terjadi kesalahan saat membuka PDF',
    description: 'Coba lagi. Jika tetap gagal, berkas mungkin bermasalah.',
  },
}
