/** Cukup tajam untuk halaman detail di layar 2x; lihat batas `replaceBookCover`. */
const MAX_WIDTH = 600
const MAX_PIXELS = 1_500_000
const MAX_BYTES = 2 * 1024 * 1024

/** Pesannya langsung untuk user. */
export class CoverError extends Error {}

/** Ukuran sampul yang diterima server, dengan perbandingan sisi yang sama. */
export function coverSize(width: number, height: number) {
  const scale = Math.min(1, MAX_WIDTH / width, Math.sqrt(MAX_PIXELS / (width * height)))
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  }
}

/** Server hanya menerima JPEG kecil; gambar apa pun yang bisa dibuka browser diubah menjadi itu. */
export async function toCoverJpeg(file: Blob): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => null)
  if (!image) throw new CoverError('Gambar ini tidak bisa dibuka. Pakai JPEG, PNG, atau WebP.')
  const canvas = document.createElement('canvas')
  Object.assign(canvas, coverSize(image.width, image.height))
  const context = canvas.getContext('2d')
  if (context) {
    // Bagian tembus pandang menjadi putih, bukan hitam.
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
  }
  image.close()
  const jpeg = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.88),
  )
  // Safari menahan memori canvas sampai ukurannya nol.
  canvas.width = canvas.height = 0
  if (!context || !jpeg || jpeg.size > MAX_BYTES)
    throw new CoverError('Gambar ini tidak bisa diolah. Coba gambar lain.')
  return jpeg
}
