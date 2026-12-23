/** Kegagalan satu berkas, dengan pesan yang siap ditampilkan. */
export class UploadError extends Error {
  /** Masuk akal dicoba lagi oleh user; `false` bila berkasnya sendiri yang bermasalah. */
  readonly retryable: boolean
  /** Dicoba lagi otomatis lebih dulu. */
  readonly temporary: boolean

  constructor(message: string, kind: 'file' | 'temporary') {
    super(message)
    this.name = 'UploadError'
    this.retryable = this.temporary = kind === 'temporary'
  }
}

export const passwordError = () =>
  new UploadError('Dilindungi kata sandi. Hapus kata sandinya dulu, lalu pilih lagi.', 'file')
export const invalidError = () => new UploadError('Berkas ini rusak atau bukan PDF.', 'file')
export const unreadableError = () =>
  new UploadError(
    'Berkas tidak bisa dibaca. Mungkin sudah dipindah atau diubah; pilih lagi berkasnya.',
    'file',
  )
export const disconnectedError = () =>
  new UploadError('Berkas gagal dikirim. Periksa koneksi, lalu coba lagi.', 'temporary')
export const tooLargeError = (maxBytes: number) =>
  new UploadError(`Terlalu besar. Batasnya ${Math.floor(maxBytes / 1024 ** 2)} MB.`, 'file')
