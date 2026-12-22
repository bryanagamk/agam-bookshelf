import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type TouchEvent,
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { isTouchDevice, useDevicePixelRatio } from './environment'
import { keyToAction, swipeAction, type ReaderAction, type TouchPoint } from './input'
import {
  anchorAt,
  anchorTop,
  clamp,
  clampPage,
  computeLayout,
  CSS_PX_PER_POINT,
  currentPageAt,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_PIXELS_TOUCH,
  PAGE_GAP,
  stepZoom,
  visiblePages,
  type Anchor,
  type Layout,
  type Size,
} from './layout'
import { OutlinePanel, type OutlineNode } from './OutlinePanel'
import { PageView, type RenderPageOverlay } from './PageView'
import { resolveDestination } from './pdf/destination'
import type { PdfjsModule } from './pdf/pdfjs'
import type { ReaderPreferences } from './preferences'
import { ReaderToolbar } from './ReaderToolbar'
import { trackTextSelection } from './textSelection'

export interface PdfReaderHandle {
  /** `y` is the vertical position to bring to the top of the view, 0 (default) to 1. */
  goToPage: (page: number, options?: { y?: number }) => void
}

/** Pages rendered beyond each edge of the viewport. */
const OVERSCAN = 1

interface DocumentViewProps {
  pdfjs: PdfjsModule
  doc: PDFDocumentProxy
  /** Size of the initial page, assumed for every page that has not been opened yet. */
  defaultSize: Size
  initialPage: number
  preferences: ReaderPreferences
  onPreferencesChange: (change: Partial<ReaderPreferences>) => void
  onPageChange?: (page: number, pageCount: number) => void
  renderPageOverlay?: RenderPageOverlay
  toolbarStart?: ReactNode
  toolbarEnd?: ReactNode
  /** Part of the file could not be downloaded, so some pages will not load. */
  incomplete: boolean
  /** Reopens the document at the given page. */
  onReload: (page: number) => void
  ref?: Ref<PdfReaderHandle>
}

function scrollTopFor(layout: Layout, anchor: Anchor, viewportHeight: number): number {
  return clamp(anchorTop(layout, anchor), 0, Math.max(0, layout.height - viewportHeight))
}

export function DocumentView({
  pdfjs,
  doc,
  defaultSize,
  initialPage,
  preferences,
  onPreferencesChange,
  onPageChange,
  renderPageOverlay,
  toolbarStart,
  toolbarEnd,
  incomplete,
  onReload,
  ref,
}: DocumentViewProps) {
  const pageCount = doc.numPages

  const rootRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const outlineButtonRef = useRef<HTMLButtonElement>(null)

  const [container, setContainer] = useState<Size | null>(null)
  const [sizes, setSizes] = useState<ReadonlyMap<number, Size>>(() => new Map())
  /** Where the reader is. The scroll position follows from it, never the other way round. */
  const [position, setPosition] = useState<{ anchor: Anchor; page: number }>(() => ({
    anchor: { page: initialPage, ratio: 0, offset: -PAGE_GAP },
    page: initialPage,
  }))
  /** Changes on every jump, so that jumping to the same place twice scrolls again. */
  const [jump, setJump] = useState(0)
  const [selectedPages, setSelectedPages] = useState<number[]>([])
  const [outline, setOutline] = useState<OutlineNode[]>([])
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [hasFailedPage, setHasFailedPage] = useState(false)
  const devicePixelRatio = useDevicePixelRatio()
  const [maxCanvasPixels] = useState(() =>
    isTouchDevice() ? MAX_CANVAS_PIXELS_TOUCH : MAX_CANVAS_PIXELS,
  )

  const page = position.page
  const layout = useMemo(
    () =>
      container &&
      computeLayout(pageCount, (n) => sizes.get(n) ?? defaultSize, preferences.zoom, container),
    [container, pageCount, sizes, defaultSize, preferences.zoom],
  )

  // ---- Geometry ---------------------------------------------------------------------------

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const measure = () => {
      const width = scroller.clientWidth
      const height = scroller.clientHeight
      if (width === 0 || height === 0) return // hidden: keep the last known size
      setContainer((old) =>
        old?.width === width && old.height === height ? old : { width, height },
      )
    }
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])

  /** scrollTop we set ourselves; the scroll event it causes must not move the anchor. */
  const ownScrollTop = useRef<number | null>(null)
  const scrollLeft = useRef(0)
  const contentWidth = useRef(0)

  const applyPosition = useEffectEvent((next: Layout, viewport: Size) => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const top = scrollTopFor(next, position.anchor, viewport.height)
    if (Math.abs(scroller.scrollTop - top) > 1) scroller.scrollTop = top
    ownScrollTop.current = scroller.scrollTop
    if (contentWidth.current && contentWidth.current !== next.width) {
      // Zoom around the horizontal centre of the view.
      const centre = (scrollLeft.current + viewport.width / 2) / contentWidth.current
      scroller.scrollLeft = centre * next.width - viewport.width / 2
      scrollLeft.current = scroller.scrollLeft
    }
    contentWidth.current = next.width
  })
  useLayoutEffect(() => {
    if (layout && container) applyPosition(layout, container)
  }, [layout, container, jump])

  const onScroll = () => {
    const scroller = scrollerRef.current
    if (!scroller || !layout || !container) return
    scrollLeft.current = scroller.scrollLeft
    const top = scroller.scrollTop
    if (ownScrollTop.current !== null && Math.abs(top - ownScrollTop.current) <= 1) return
    ownScrollTop.current = null
    setPosition({
      anchor: anchorAt(layout, top),
      page: currentPageAt(layout, top, container.height),
    })
  }

  const onPageSize = useCallback(
    (pageNumber: number, size: Size) => {
      setSizes((old) => {
        const known = old.get(pageNumber) ?? defaultSize
        if (known.width === size.width && known.height === size.height) return old
        return new Map(old).set(pageNumber, size)
      })
    },
    [defaultSize],
  )

  // ---- Navigation -------------------------------------------------------------------------

  const goToPage = useCallback(
    (target: number, options: { y?: number } = {}) => {
      const next = clampPage(target, pageCount)
      const anchor = { page: next, ratio: clamp(options.y ?? 0, 0, 1), offset: -PAGE_GAP }
      setPosition({ anchor, page: next })
      setJump((count) => count + 1)
    },
    [pageCount],
  )
  useImperativeHandle(ref, () => ({ goToPage }), [goToPage])

  const reportPage = useEffectEvent((current: number) => onPageChange?.(current, pageCount))
  const reportedPage = useRef(initialPage)
  useEffect(() => {
    if (reportedPage.current === page) return
    reportedPage.current = page
    reportPage(page)
  }, [page])

  const effectiveZoom = layout ? layout.pages[page - 1].scale / CSS_PX_PER_POINT : 1

  const run = (action: ReaderAction) => {
    switch (action) {
      case 'next-page':
        return goToPage(page + 1)
      case 'previous-page':
        return goToPage(page - 1)
      case 'first-page':
        return goToPage(1)
      case 'last-page':
        return goToPage(pageCount)
      case 'zoom-in':
        return onPreferencesChange({ zoom: stepZoom(effectiveZoom, 1) })
      case 'zoom-out':
        return onPreferencesChange({ zoom: stepZoom(effectiveZoom, -1) })
      case 'fit-width':
        return onPreferencesChange({ zoom: 'fit-width' })
    }
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const action = rootRef.current && keyToAction(event, rootRef.current)
    if (!action) return
    event.preventDefault()
    run(action)
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  useEffect(() => {
    // Give native scroll keys a target right away, unless the user is already busy elsewhere.
    const scroller = scrollerRef.current
    if (scroller && document.activeElement?.contains(scroller)) {
      // No focus ring yet: the user did not ask for focus. It appears once they use the keyboard.
      scroller.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    }
  }, [])

  const canPanSideways = layout !== null && container !== null && layout.width > container.width
  const touchStart = useRef<TouchPoint | null>(null)
  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches[0]
    const zoomedByBrowser = (window.visualViewport?.scale ?? 1) > 1.01
    // Leave the screen edges to the browser's own back/forward gesture.
    const nearEdge = touch.clientX < 24 || touch.clientX > window.innerWidth - 24
    touchStart.current =
      event.touches.length > 1 || canPanSideways || zoomedByBrowser || nearEdge
        ? null
        : { x: touch.clientX, y: touch.clientY, time: event.timeStamp }
  }
  const onTouchEnd = (event: TouchEvent) => {
    const start = touchStart.current
    touchStart.current = null
    const touch = event.changedTouches[0]
    if (!start || document.getSelection()?.isCollapsed === false) return
    const end = { x: touch.clientX, y: touch.clientY, time: event.timeStamp }
    const action = swipeAction(start, end)
    if (action) run(action)
  }

  // ---- Text selection, outline, failures ----------------------------------------------------

  useEffect(() => {
    if (!scrollerRef.current) return
    return trackTextSelection(scrollerRef.current, (pages) =>
      setSelectedPages((old) => (String(old) === String(pages) ? old : pages)),
    )
  }, [])

  useEffect(() => {
    let active = true
    doc.getOutline().then(
      (items) => active && setOutline(items ?? []),
      () => {}, // a broken outline just means no table of contents
    )
    return () => {
      active = false
    }
  }, [doc])

  const closeOutline = () => {
    setOutlineOpen(false)
    outlineButtonRef.current?.focus()
  }
  const onOutlineSelect = async (item: OutlineNode) => {
    const target = await resolveDestination(doc, item.dest)
    if (!target) return
    goToPage(target.page, { y: target.y })
    // On narrow screens the panel covers the page.
    if ((rootRef.current?.clientWidth ?? 0) < 768) {
      setOutlineOpen(false)
      scrollerRef.current?.focus({ preventScroll: true })
    }
  }

  const onPageError = useCallback(() => setHasFailedPage(true), [])
  const latestPage = useRef(page)
  useEffect(() => {
    latestPage.current = page
  }, [page])
  const reload = useCallback(() => onReload(latestPage.current), [onReload])

  // ---- Render -------------------------------------------------------------------------------

  let mounted: number[] = []
  if (layout && container) {
    const top = scrollTopFor(layout, position.anchor, container.height)
    const { first, last } = visiblePages(layout, top, container.height, OVERSCAN)
    mounted = Array.from({ length: last - first + 1 }, (_, index) => first + index)
    // Unmounting an end of the text selection would drop the selection.
    const pinned = selectedPages.filter((n) => n < first || n > last)
    mounted = [...mounted, ...pinned].sort((a, b) => a - b)
  }

  return (
    <div ref={rootRef} className="agam-document">
      <ReaderToolbar
        page={page}
        pageCount={pageCount}
        effectiveZoom={effectiveZoom}
        preferences={preferences}
        onPreferencesChange={onPreferencesChange}
        onGoToPage={goToPage}
        onFocusDocument={() => scrollerRef.current?.focus({ preventScroll: true })}
        hasOutline={outline.length > 0}
        outlineOpen={outlineOpen}
        onToggleOutline={() => (outlineOpen ? closeOutline() : setOutlineOpen(true))}
        outlineButtonRef={outlineButtonRef}
        start={toolbarStart}
        end={toolbarEnd}
      />
      {(incomplete || hasFailedPage) && (
        <div className="agam-banner" role="alert">
          <span>Sebagian halaman gagal dimuat.</span>
          <button type="button" className="agam-button agam-button-solid" onClick={reload}>
            Muat ulang
          </button>
        </div>
      )}
      <div className="agam-body">
        {outlineOpen && (
          <OutlinePanel
            items={outline}
            onSelect={(item) => void onOutlineSelect(item)}
            onClose={closeOutline}
          />
        )}
        <div
          ref={scrollerRef}
          className="agam-scroller"
          role="region"
          aria-label="Isi dokumen"
          tabIndex={0}
          style={{ touchAction: canPanSideways ? undefined : 'pan-y pinch-zoom' }}
          onScroll={onScroll}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onTouchCancel={() => {
            touchStart.current = null
          }}
        >
          {layout && (
            <div className="agam-content" style={{ width: layout.width, height: layout.height }}>
              {mounted.map((n) => {
                const box = layout.pages[n - 1]
                return (
                  <PageView
                    key={n}
                    pdfjs={pdfjs}
                    doc={doc}
                    pageNumber={n}
                    box={box}
                    left={Math.floor((layout.width - box.width) / 2)}
                    devicePixelRatio={devicePixelRatio}
                    maxCanvasPixels={maxCanvasPixels}
                    theme={preferences.theme}
                    renderOverlay={renderPageOverlay}
                    onSize={onPageSize}
                    onError={onPageError}
                    onReload={reload}
                  />
                )
              })}
            </div>
          )}
        </div>
      </div>
      <PageAnnouncer page={page} pageCount={pageCount} />
    </div>
  )
}

/** Tells screen readers the page, once the user stops moving. */
function PageAnnouncer({ page, pageCount }: { page: number; pageCount: number }) {
  const [text, setText] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setText(`Halaman ${page} dari ${pageCount}`), 700)
    return () => clearTimeout(timer)
  }, [page, pageCount])
  return (
    <p className="sr-only" role="status">
      {text}
    </p>
  )
}
