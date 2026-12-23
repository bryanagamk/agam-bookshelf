import book from '../../../mocks/public/mock-assets/contoh-buku.pdf?inline'
import scan from '../../../../../testdata/pdf/scanned-image-only.pdf?inline'
import text from '../../../../../testdata/pdf/text-with-metadata.pdf?inline'

/** testdata has no turned page, so add /Rotate here; pdf.js rebuilds the shifted xref table. */
function turned(dataUrl: string, degrees: number): string {
  const [head, body] = dataUrl.split(',')
  return `${head},${btoa(atob(body).replaceAll('/MediaBox', `/Rotate ${degrees} /MediaBox`))}`
}

export const SAMPLES = [
  { id: 'buku', label: 'Buku contoh', src: book, page: 5 },
  { id: 'putar', label: 'Halaman putar 90°', src: turned(text, 90), page: 1 },
  { id: 'putar270', label: 'Halaman putar 270°', src: turned(text, 270), page: 1 },
  { id: 'pindai', label: 'Hasil pindai', src: scan, page: 1 },
]
