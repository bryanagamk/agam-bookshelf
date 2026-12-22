import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

/** Which entry of an explicit destination array holds the target's top coordinate. */
const TOP_INDEX: Record<string, number> = { XYZ: 3, FitH: 2, FitBH: 2, FitR: 5 }

export interface PagePosition {
  page: number
  /** Vertical position on the page, 0 (top) to 1 (bottom). */
  y: number
}

/** Resolves an outline destination; null when it is broken or points nowhere. */
export async function resolveDestination(
  doc: PDFDocumentProxy,
  dest: string | unknown[] | null,
): Promise<PagePosition | null> {
  try {
    const explicit: unknown = typeof dest === 'string' ? await doc.getDestination(dest) : dest
    if (!Array.isArray(explicit)) return null
    const target: unknown = explicit[0]
    const index =
      typeof target === 'number'
        ? target
        : await doc.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0])
    if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) return null

    const kind = (explicit[1] as { name?: string } | undefined)?.name ?? ''
    const top: unknown = explicit[TOP_INDEX[kind]]
    if (typeof top !== 'number') return { page: index + 1, y: 0 }
    const viewport = (await doc.getPage(index + 1)).getViewport({ scale: 1 })
    const y = Number(viewport.convertToViewportPoint(0, top)[1]) / viewport.height
    return { page: index + 1, y: Math.min(Math.max(y, 0), 1) }
  } catch {
    return null
  }
}
