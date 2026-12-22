/**
 * The only place that touches pdf.js at runtime. The library, its worker and its data files are
 * loaded on demand from our own origin, so nothing here ends up in the initial bundle.
 * (Upload cover rendering, AB-027, can reuse `loadPdfjs` and `documentOptions`.)
 *
 * The *legacy* build is deliberate: the modern one needs APIs (e.g. `Map.getOrInsertComputed`)
 * that Safari/iOS only got very recently.
 */
export type PdfjsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs')

let modulePromise: Promise<PdfjsModule> | null = null

export function loadPdfjs(): Promise<PdfjsModule> {
  modulePromise ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ])
    .then(([pdfjs, worker]) => {
      // Node (Vitest) has no Worker; there pdf.js falls back to its own default path.
      if (typeof Worker !== 'undefined') pdfjs.GlobalWorkerOptions.workerSrc = worker.default
      return pdfjs
    })
    .catch((error: unknown) => {
      modulePromise = null // allow "Coba lagi" after a failed chunk download
      throw error
    })
  return modulePromise
}

/** Serves CMaps, standard fonts and image decoders from content-hashed build assets. */
class AssetDataFactory {
  async fetch({ filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const { pdfAssetUrl } = await import('./pdfAssets')
    const url = pdfAssetUrl(filename)
    if (!url) throw new Error(`Unknown pdf.js asset: ${filename}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Unable to load pdf.js asset ${filename}: ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}

/** pdf.js wants non-empty base URLs; `AssetDataFactory` only looks at the file name. */
const ASSET_BASE = 'pdfjs-assets/'

/** Options shared by every `getDocument` call; add `data` or `range`. */
export function documentOptions() {
  return {
    cMapUrl: ASSET_BASE,
    standardFontDataUrl: ASSET_BASE,
    wasmUrl: ASSET_BASE,
    useWorkerFetch: false,
    BinaryDataFactory: AssetDataFactory,
    disableWorkerRendering: true,
  }
}
