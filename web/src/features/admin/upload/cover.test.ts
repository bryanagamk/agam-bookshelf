import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadPdfjs } from '@/features/reader/pdf/pdfjs'
import { readFirstPage } from './cover'

// pdf.js meminta font standar. Tanpa ini Vitest mengolah ±200 modul aset di dalam test, bergantian
// dengan semua berkas test lain, padahal jsdom tetap tidak bisa mengambil font itu.
vi.mock('@/features/reader/pdf/pdfAssets', () => ({ pdfAssetUrl: () => undefined }))

// Dimuat di luar test: `readFirstPage` menyembunyikan sebab kegagalannya di balik pesan untuk user.
await loadPdfjs()

const DIR = join(import.meta.dirname, '../../../../../testdata/pdf')

function sample(name: string): File {
  const bytes = new Uint8Array(readFileSync(join(DIR, name)))
  return {
    name,
    size: bytes.length,
    slice: (from: number, to: number) => ({
      arrayBuffer: async () => bytes.slice(from, to).buffer,
    }),
  } as unknown as File
}
const signal = new AbortController().signal

describe('readFirstPage', () => {
  it.each([
    ['encrypted-user-password.pdf', /kata sandi/],
    ['corrupt-truncated.pdf', /rusak/],
    ['not-a-pdf.pdf', /bukan PDF/],
  ])('refuses %s', async (name, message) => {
    await expect(readFirstPage(sample(name), signal)).rejects.toMatchObject({
      name: 'UploadError',
      message,
      retryable: false,
    })
  })

  // jsdom tidak bisa menggambar; hasil gambarnya diuji di Chromium dengan server asli.
  it.each(['encrypted-owner-password-only.pdf', 'large-320-pages.pdf'])(
    'accepts %s even if nothing can be drawn',
    async (name) => {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
      await expect(readFirstPage(sample(name), signal)).resolves.toMatchObject({ cover: null })
    },
  )

  it('reads the text, also if nothing can be drawn', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const { text } = await readFirstPage(sample('text-with-metadata.pdf'), signal)
    expect(text).toMatch(/\w+ \w+/)
  })

  it('says so when the file cannot be read', async () => {
    const file = sample('large-320-pages.pdf')
    file.slice = () => ({ arrayBuffer: () => Promise.reject(new Error('gone')) }) as unknown as Blob
    await expect(readFirstPage(file, signal)).rejects.toMatchObject({ message: /tidak bisa dibaca/ })
  })

  it('stops when cancelled', async () => {
    const abort = new AbortController()
    const cover = readFirstPage(sample('large-320-pages.pdf'), abort.signal)
    abort.abort()
    await expect(cover).rejects.toMatchObject({ name: 'AbortError' })
  })
})
