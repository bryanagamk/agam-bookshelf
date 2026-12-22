/**
 * URLs of the pdf.js data files, emitted by Vite as separate hashed assets. This map is its own
 * lazy chunk, loaded only when a document actually needs a CMap, standard font or image decoder.
 */
const urls = import.meta.glob<string>(
  [
    '/node_modules/pdfjs-dist/cmaps/*.bcmap',
    '/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}',
    '/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm',
  ],
  { eager: true, query: '?url&no-inline', import: 'default' },
)

const byName = new Map(
  Object.entries(urls).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]),
)

export function pdfAssetUrl(filename: string): string | undefined {
  return byName.get(filename)
}
