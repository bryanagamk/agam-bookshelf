import { expect, it, vi } from 'vitest'
import { readFirstPage } from './cover'

const received = vi.fn()
class Transport {
  requestDataRange?: (begin: number, end: number) => void
  onDataRange = received
}
// Worker tiruan: yang asli berbagi thread dengan test, jadi pelepasannya terlihat sebagai error.
vi.mock('@/features/reader/pdf/pdfjs', () => ({
  documentOptions: () => ({}),
  loadPdfjs: async () => ({
    PDFDataRangeTransport: Transport,
    getDocument: ({ range }: { range: Transport }) => {
      range.requestDataRange!(0, 10)
      return { promise: new Promise(() => {}), destroy: async () => {} }
    },
  }),
}))

it('hands nothing to pdf.js after it was cancelled', async () => {
  let answer = () => {}
  const late = new Promise<ArrayBuffer>((resolve) => (answer = () => resolve(new ArrayBuffer(10))))
  const reads = vi
    .fn()
    .mockResolvedValueOnce(new TextEncoder().encode('%PDF-1.7').buffer)
    .mockReturnValueOnce(late)
  const file = { size: 10, slice: () => ({ arrayBuffer: reads }) } as unknown as File
  const abort = new AbortController()
  const cover = readFirstPage(file, abort.signal)
  await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
  abort.abort()
  await expect(cover).rejects.toMatchObject({ name: 'AbortError' })
  answer()
  await new Promise((resolve) => setTimeout(resolve))
  expect(received).not.toHaveBeenCalled()
})
