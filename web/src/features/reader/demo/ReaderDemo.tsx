import { useCallback, useEffect, useState } from 'react'
import { PdfReader, type PageOverlayContext } from '..'

const SAMPLE_PDF = '/mock-assets/sample.pdf'

/**
 * Dev-only playground at `/dev/reader`: pick a local PDF, or pass `?src=<url>&page=<n>`.
 * "Overlay" outlines the page box and shows what `renderPageOverlay` receives.
 */
export function Component() {
  const [params] = useState(() => new URLSearchParams(window.location.search))
  const [src, setSrc] = useState(params.get('src') ?? SAMPLE_PDF)
  const [showOverlay, setShowOverlay] = useState(params.has('overlay'))

  useEffect(() => () => URL.revokeObjectURL(src), [src])

  const renderOverlay = useCallback(
    (page: PageOverlayContext) => (
      <div className="h-full border-2 border-sky-500/60 text-right font-mono text-[10px]">
        <span className="bg-sky-600 px-1 text-white">
          {page.pageNumber} · {page.width}×{page.height} · {page.scale.toFixed(2)} ·{' '}
          {page.textLayerStatus}
        </span>
      </div>
    ),
    [],
  )

  return (
    <main id="main" tabIndex={-1} className="flex h-dvh flex-col outline-none">
      <div className="flex flex-wrap items-center gap-3 bg-stone-800 px-3 py-2 text-sm text-white">
        <label>
          <span className="sr-only">Pilih PDF lokal</span>
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="max-w-56"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) setSrc(URL.createObjectURL(file))
            }}
          />
        </label>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={showOverlay}
            onChange={(event) => setShowOverlay(event.target.checked)}
          />
          Overlay
        </label>
      </div>
      <div className="min-h-0 flex-1">
        <PdfReader
          src={src}
          initialPage={Number(params.get('page') ?? 1)}
          renderPageOverlay={showOverlay ? renderOverlay : undefined}
        />
      </div>
    </main>
  )
}
