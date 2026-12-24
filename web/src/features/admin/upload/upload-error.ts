/** Kegagalan satu berkas, dengan pesan yang siap ditampilkan. */
export class UploadError extends Error {
  /** Masuk akal dicoba lagi oleh user; `false` bila berkasnya sendiri yang bermasalah. */
  readonly retryable: boolean
  /** Dicoba lagi otomatis lebih dulu. */
  readonly temporary: boolean
  readonly disconnected: boolean

  constructor(message: string, kind: 'permanent' | 'storage' | 'disconnected') {
    super(message)
    this.name = 'UploadError'
    this.retryable = this.temporary = kind !== 'permanent'
    this.disconnected = kind === 'disconnected'
  }
}

export const passwordError = () =>
  new UploadError('Dilindungi kata sandi. Hapus kata sandinya dulu, lalu pilih lagi.', 'permanent')
export const invalidError = () => new UploadError('Berkas ini rusak atau bukan PDF.', 'permanent')
export const unreadableError = () =>
  new UploadError(
    'Berkas tidak bisa dibaca. Mungkin sudah dipindah atau diubah; pilih lagi berkasnya.',
    'permanent',
  )
export const disconnectedError = () =>
  new UploadError('Berkas gagal dikirim. Periksa koneksi, lalu coba lagi.', 'disconnected')
/** Penyimpanan menjawab, jadi koneksinya baik-baik saja. */
export const storageError = (status: number) =>
  new UploadError(`Penyimpanan di server menolak berkas ini (kode ${status}). Coba lagi nanti.`, 'storage')
export const NOT_ALLOWED = 'Tidak diunggah: akun Anda tidak lagi boleh mengunggah.'
export const notAllowedError = () => new UploadError(NOT_ALLOWED, 'permanent')
export const tooLargeError = (maxBytes: number) =>
  new UploadError(`Terlalu besar. Batasnya ${Math.floor(maxBytes / 1024 ** 2)} MB.`, 'permanent')
