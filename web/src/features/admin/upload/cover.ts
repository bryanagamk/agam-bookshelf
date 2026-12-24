import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { documentOptions, loadPdfjs, type PdfjsModule } from '@/features/reader/pdf/pdfjs'
import { disconnectedError, invalidError, passwordError, unreadableError } from './upload-error'

/** Batas server: lebar 600 px, 1,5 juta piksel, 2 MB. */
const MAX_WIDTH = 600
const MAX_PIXELS = 1_400_000
const MAX_BYTES = 2 * 1024 ** 2

const CHUNK = 256 * 1024
/**
 * Yang dibaca pdf.js tetap di memori. Biasanya hanya sebagian kecil dari berkasnya, tetapi PDF yang
 * daftar isinya rusak dibaca seluruhnya: lebih baik tanpa sampul daripada tab ponsel mati.
 */
const MAX_READ = 96 * 1024 ** 2
/** Gambar yang lebih besar dilewati pdf.js. A4 600 dpi berisi 35 juta piksel. */
const MAX_IMAGE_PIXELS = 40_000_000
const TIMEOUT_MS = 30_000

/** Server mencari penanda ini di tempat yang sama. */
const HEADER = '%PDF-'
const HEADER_WITHIN = 1024

/** Batas server untuk `first_page_text`. */
const MAX_TEXT = 20_000

export interface FirstPage {
  /** Halaman pertama sebagai JPEG, atau `null` bila tidak bisa digambar. */
  cover: Blob | null
  /** Untuk mengenali paper dari DOI-nya. Kosong untuk hasil scan. */
  text: string
}

/**
 * Sampul dan teks dari halaman pertama. Melempar `UploadError` untuk
 * berkas yang pasti ditolak server, supaya tidak diunggah percuma.
 *
 * Panggil satu per satu: setiap dokumen punya worker sendiri, yang dilepas sebelum fungsi ini selesai.
 */
export async function readFirstPage(file: File, signal: AbortSignal): Promise<FirstPage> {
  const start = new TextDecoder('latin1').decode(await read(file, 0, HEADER_WITHIN))
  if (!start.includes(HEADER)) throw invalidError()
  const pdfjs = await loadPdfjs().catch(() => {
    throw disconnectedError()
  })
  signal.throwIfAborted()

  const reading = new AbortController()
  const stop = (reason: unknown) => reading.abort(reason)
  const stopped = new Promise<never>((_, reject) => {
    reading.signal.addEventListener('abort', () => reject(reading.signal.reason as Error))
  })
  const onAbort = () => stop(signal.reason)
  signal.addEventListener('abort', onAbort)
  const timer = setTimeout(() => stop(new Error('timeout')), TIMEOUT_MS)
  const task = open(pdfjs, file, reading)
  const result: FirstPage = { cover: null, text: '' }
  const work = async () => {
    const page = await (await task.promise).getPage(1)
    // Yang satu tetap dipakai bila yang lain gagal.
    result.cover = await draw(page).catch(() => null)
    result.text = await textOf(page).catch(() => '')
  }
  try {
    await Promise.race([work(), stopped])
    return result
  } catch (error) {
    signal.throwIfAborted()
    // Kelas error hilang saat melewati worker, jadi dikenali dari namanya.
    const name = error instanceof Error ? error.name : ''
    if (name === 'PasswordException') throw passwordError()
    if (name === 'InvalidPDFException') throw invalidError()
    if (name === 'UploadError') throw error
    return result
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    stop(new Error('finished'))
    await task.destroy().catch(() => {})
  }
}

export async function read(file: File, from: number, to: number): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.slice(from, to).arrayBuffer())
  } catch {
    throw unreadableError()
  }
}

/** pdf.js meminta hanya bagian yang diperlukan, jadi berkas besar tidak dimuat utuh. */
function open(pdfjs: PdfjsModule, file: File, reading: AbortController) {
  const transport = new pdfjs.PDFDataRangeTransport(file.size, null)
  let total = 0
  transport.requestDataRange = (begin: number, end: number) => {
    total += end - begin
    if (total > MAX_READ) reading.abort(new Error('too much to read'))
    if (reading.signal.aborted) return
    read(file, begin, end).then(
      (data) => {
        // pdf.js melempar error di luar jangkauan kita bila dokumennya sudah dilepas.
        if (!reading.signal.aborted) transport.onDataRange(begin, data)
      },
      (error: unknown) => reading.abort(error),
    )
  }
  return pdfjs.getDocument({
    ...documentOptions(),
    range: transport,
    rangeChunkSize: CHUNK,
    disableStream: true,
    disableAutoFetch: true,
    maxImageSize: MAX_IMAGE_PIXELS,
  })
}

async function textOf(page: PDFPageProxy): Promise<string> {
  const { items } = await page.getTextContent()
  const text = items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join('')
  return text.slice(0, MAX_TEXT)
}

async function draw(page: PDFPageProxy): Promise<Blob | null> {
  const { width, height } = page.getViewport({ scale: 1 })
  const scale = Math.min(MAX_WIDTH / width, Math.sqrt(MAX_PIXELS / (width * height)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(width * scale))
  canvas.height = Math.max(1, Math.floor(height * scale))
  try {
    // `print`: tidak memakai requestAnimationFrame, yang berhenti di tab latar belakang.
    await page.render({ canvas, viewport: page.getViewport({ scale }), intent: 'print' }).promise
    if (isBlank(canvas)) return null
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
    )
    return blob && blob.size <= MAX_BYTES ? blob : null
  } finally {
    // Safari menahan memori canvas sampai ukurannya nol.
    canvas.width = canvas.height = 0
  }
}

/** Halaman kosong, atau gambarnya dilewati: sampul buatan dengan judul lebih berguna. */
function isBlank(canvas: HTMLCanvasElement): boolean {
  const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
  if (!data) return false
  for (let i = 4; i < data.length; i += 1) {
    if (Math.abs(data[i]! - data[i % 4]!) > 8) return false
  }
  return true
}
