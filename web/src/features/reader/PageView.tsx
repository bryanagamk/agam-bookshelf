import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { canvasSize, type PageBox, type Size } from './layout'
import type { PdfjsModule } from './pdf/pdfjs'
import type { ReaderTheme } from './preferences'
import { END_OF_CONTENT_CLASS, TEXT_LAYER_CLASS } from './textSelection'

/** `empty`: the page has no text at all (a scan), so there is nothing to select or highlight. */
export type TextLayerStatus = 'loading' | 'ready' | 'empty' | 'error'

/** What an overlay (annotation layer) gets to know about the page it is drawn on. */
export interface PageOverlayContext {
  /** 1-based. */
  pageNumber: number
  /** Page box in CSS px. The overlay, the canvas and the text layer all have exactly this size. */
  width: number
  height: number
  /** CSS px per PDF point. */
  scale: number
  /** pdf.js viewport at `scale`, for converting to and from PDF coordinates. */
  viewport: PageViewport
  /** Element holding the selectable text; its client rect equals the page box. */
  textLayer: HTMLElement | null
  /** Text spans exist in `textLayer` only once this is `ready`. */
  textLayerStatus: TextLayerStatus
  theme: ReaderTheme
}

export type RenderPageOverlay = (context: PageOverlayContext) => ReactNode

interface PageViewProps {
  pdfjs: PdfjsModule
  doc: PDFDocumentProxy
  pageNumber: number
  box: PageBox
  left: number
  devicePixelRatio: number
  maxCanvasPixels: number
  theme: ReaderTheme
  renderOverlay?: RenderPageOverlay
  onSize: (pageNumber: number, size: Size) => void
  onError: () => void
  onReload: () => void
}

/** Pages flung past during a fast scroll unmount within this delay and never start any work. */
const START_DELAY_MS = 60
/** While zooming or resizing, the old canvas is stretched until the size settles. */
const RESCALE_DELAY_MS = 150

function releaseCanvas(canvas: HTMLCanvasElement) {
  // Safari keeps the backing store of detached canvases until GC; zero size frees it at once.
  canvas.width = 0
  canvas.height = 0
  canvas.remove()
}

export const PageView = memo(function PageView(props: PageViewProps) {
  const { pdfjs, doc, pageNumber, box, theme, renderOverlay, onSize, onError } = props
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [failed, setFailed] = useState(false)
  const [painted, setPainted] = useState(false)
  const [textLayer, setTextLayer] = useState<HTMLDivElement | null>(null)
  const [textLayerStatus, setTextLayerStatus] = useState<TextLayerStatus>('loading')
  const canvasHost = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    let loaded: PDFPageProxy | null = null
    const timer = setTimeout(() => {
      doc.getPage(pageNumber).then(
        (result) => {
          if (!active) return
          loaded = result
          const { width, height } = result.getViewport({ scale: 1 })
          onSize(pageNumber, { width, height })
          setPage(result)
        },
        () => {
          if (!active) return
          setFailed(true)
          onError()
        },
      )
    }, START_DELAY_MS)
    return () => {
      active = false
      clearTimeout(timer)
      loaded?.cleanup() // drop the operator list and decoded images of pages out of view
    }
  }, [doc, pageNumber, onSize, onError])

  const { width: canvasWidth, height: canvasHeight } = canvasSize(
    box,
    props.devicePixelRatio,
    props.maxCanvasPixels,
  )

  useEffect(() => {
    const host = canvasHost.current
    if (!page || !host) return
    let active = true
    let cancel = () => {}
    const start = () => {
      // Draw off-screen and swap when complete, so re-rendering after a zoom never flashes.
      const canvas = document.createElement('canvas')
      canvas.width = canvasWidth
      canvas.height = canvasHeight
      const viewport = page.getViewport({ scale: 1 })
      const task = page.render({
        canvas,
        viewport,
        transform: [canvasWidth / viewport.width, 0, 0, canvasHeight / viewport.height, 0, 0],
      })
      cancel = () => task.cancel()
      task.promise.then(
        () => {
          if (!active) return releaseCanvas(canvas)
          const stale = [...host.querySelectorAll('canvas')]
          host.append(canvas)
          stale.forEach(releaseCanvas)
          setPainted(true)
        },
        () => {
          releaseCanvas(canvas)
          if (!active) return
          setFailed(true)
          onError()
        },
      )
    }
    const timer = setTimeout(start, host.firstChild ? RESCALE_DELAY_MS : 0)
    return () => {
      active = false
      clearTimeout(timer)
      cancel()
    }
  }, [page, canvasWidth, canvasHeight, onError])

  useEffect(() => {
    const host = canvasHost.current
    return () => host?.querySelectorAll('canvas').forEach(releaseCanvas)
  }, [])

  // The text layer is built once per page. Its spans are positioned in % and sized through
  // `--total-scale-factor`, so zooming rescales it in CSS and keeps the user's selection.
  useEffect(() => {
    if (!page || !textLayer) return
    let active = true
    const layer = new pdfjs.TextLayer({
      textContentSource: page.streamTextContent(),
      container: textLayer,
      viewport: page.getViewport({ scale: 1 }),
    })
    layer.render().then(
      () => {
        if (!active) return
        const filler = document.createElement('div')
        filler.className = END_OF_CONTENT_CLASS
        textLayer.append(filler)
        const hasText = layer.textContentItemsStr.some((text) => text.trim() !== '')
        setTextLayerStatus(hasText ? 'ready' : 'empty')
      },
      () => {
        if (active) setTextLayerStatus('error')
      },
    )
    return () => {
      active = false
      layer.cancel()
      textLayer.replaceChildren()
      setTextLayerStatus('loading')
    }
  }, [pdfjs, page, textLayer])

  const overlay = useMemo(() => {
    if (!page || !renderOverlay) return null
    return renderOverlay({
      pageNumber,
      width: box.width,
      height: box.height,
      scale: box.scale,
      viewport: page.getViewport({ scale: box.scale }),
      textLayer,
      textLayerStatus,
      theme,
    })
  }, [page, renderOverlay, pageNumber, box, textLayer, textLayerStatus, theme])

  return (
    <div
      role="group"
      aria-label={`Halaman ${pageNumber}`}
      aria-busy={!painted && !failed}
      data-page-number={pageNumber}
      data-text-layer-status={textLayerStatus}
      className="agam-page"
      style={{
        top: box.top,
        left: props.left,
        width: box.width,
        height: box.height,
        ['--total-scale-factor' as string]: box.scale * (page?.userUnit ?? 1),
        ['--page-width' as string]: `${box.width}px`,
        ['--page-height' as string]: `${box.height}px`,
      }}
    >
      <div ref={canvasHost} className="agam-page-canvas" aria-hidden="true" />
      {!painted && !failed && (
        <span className="agam-page-placeholder" aria-hidden="true">
          {pageNumber}
        </span>
      )}
      <div ref={setTextLayer} className={TEXT_LAYER_CLASS} />
      <div className="agam-page-overlay">{overlay}</div>
      {failed && (
        <div className="agam-page-error" role="alert">
          <p>Halaman {pageNumber} gagal dimuat.</p>
          <Button onClick={props.onReload}>Muat ulang</Button>
        </div>
      )}
    </div>
  )
})
