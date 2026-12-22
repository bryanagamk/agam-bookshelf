import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

/** Which entry of an explicit destination array holds the target's top coordinate. */
const TOP_INDEX: Record<string, number> = { XYZ: 3, FitH: 2, FitBH: 2, FitR: 5 }

export interface PagePosition {
  page: number
  /** Vertical position on the page, 0 (top) to 1 (bottom). */
  y: number
}

type Destination = string | unknown[] | null

async function explicitDestination(doc: PDFDocumentProxy, dest: Destination) {
  const explicit: unknown = typeof dest === 'string' ? await doc.getDestination(dest) : dest
  if (!Array.isArray(explicit)) return null
  const target: unknown = explicit[0]
  const index =
    typeof target === 'number'
      ? target
      : await doc.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0])
  if (!Number.isInteger(index) || index < 0 || index >= doc.numPages) return null
  return { explicit, page: index + 1 }
}

/** Only the page of a destination, without opening that page; null when it points nowhere. */
export async function destinationPage(
  doc: PDFDocumentProxy,
  dest: Destination,
): Promise<number | null> {
  try {
    return (await explicitDestination(doc, dest))?.page ?? null
  } catch {
    return null
  }
}

/** Resolves an outline destination; null when it is broken or points nowhere. */
export async function resolveDestination(
  doc: PDFDocumentProxy,
  dest: Destination,
): Promise<PagePosition | null> {
  try {
    const target = await explicitDestination(doc, dest)
    if (!target) return null
    const { explicit, page } = target
    const kind = (explicit[1] as { name?: string } | undefined)?.name ?? ''
    const top: unknown = explicit[TOP_INDEX[kind]]
    if (typeof top !== 'number') return { page, y: 0 }
    const viewport = (await doc.getPage(page)).getViewport({ scale: 1 })
    const y = Number(viewport.convertToViewportPoint(0, top)[1]) / viewport.height
    return { page, y: Math.min(Math.max(y, 0), 1) }
  } catch {
    return null
  }
}
