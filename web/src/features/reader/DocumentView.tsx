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
} from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { Button } from '@/components/ui/button'
import { chromeAfterScroll, HIDDEN, SHOWN } from './chrome'
import { DesktopBar } from './DesktopBar'
import { isTouchDevice, useDevicePixelRatio } from './environment'
import { trackGestures } from './gestures'
import { keyToAction, type ReaderAction } from './input'
import {
  anchorAt,
  anchorTop,
  clamp,
  clampPage,
  computeLayout,
  CSS_PX_PER_POINT,
  currentPageAt,
  focalPointAt,
  isStillAt,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_PIXELS_TOUCH,
  MAX_ZOOM,
  PAGE_GAP,
  pageLeft,
  pagePointAt,
  pageScale,
  smallestZoom,
  shownPages,
  stepZoom,
  visiblePages,
  type Anchor,
  type FocalPoint,
  type Layout,
  type PagePoint,
  type Size,
  type Zoom,
} from './layout'
import { MobileChrome, type ChromeProps } from './MobileChrome'
import { OutlinePanel, type OutlineNode } from './OutlinePanel'
import { PageView, type RenderPageOverlay } from './PageView'
import { resolveDestination } from './pdf/destination'
import type { PdfjsModule } from './pdf/pdfjs'
import type { ReaderPreferences, ReaderTheme } from './preferences'
import { OpenPanelsContext, useIsCompactReader } from './reader-place'
import { MAX_SELECTED_PAGES, trackTextSelection } from './textSelection'
import { chapterAt, useOutlinePages } from './useOutlinePages'

export interface PdfReaderHandle {
  /**
   * `y` is the vertical position to bring to the top of the view, 0 (default) to 1.
   * `offerReturn` shows "Kembali ke hlm. N"; use it for jumps the user asked for.
   */
  goToPage: (page: number, options?: { y?: number; offerReturn?: boolean }) => void
  /** Phones: puts the floating controls away, e.g. to make room for a menu of your own. */
  hideControls: () => void
  /** Puts the keyboard focus on the pages, e.g. when a menu of your own closes. */
  focusDocument: () => void
}

/** Where the reader is. */
interface Position {
  anchor: Anchor
  page: number
}

/** Pages rendered beyond each edge of the viewport. */
const OVERSCAN = 1
/** "Kembali ke hlm. N" goes away once the user has settled this many pages from the target. */
const RETURN_RANGE = 3
/** A pinch that ends this close to fit-to-width means fit-to-width. */
const SNAP_TO_FIT = 0.05
const DOUBLE_TAP_ZOOM = 2

interface DocumentViewProps {
  pdfjs: PdfjsModule
  doc: PDFDocumentProxy
  /** Size of the initial page, assumed for every page that has not been opened yet. */
  defaultSize: Size
  initialPage: number
  title?: string
  preferences: ReaderPreferences
  /** `preferences.theme` with "auto" resolved. */
  theme: ReaderTheme
  onPreferencesChange: (change: Partial<ReaderPreferences>) => void
  onPageChange?: (page: number, pageCount: number) => void
  onPagesShown?: (pages: readonly number[]) => void
  onUserScroll?: () => void
  renderPageOverlay?: RenderPageOverlay
  onPageTap?: (point: PagePoint) => boolean
  toolbarStart?: ReactNode
  toolbarEnd?: ReactNode
  actions?: ReactNode
  menuItems?: ReactNode
  children?: ReactNode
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
  title,
  preferences,
  theme,
  onPreferencesChange,
  onPageChange,
  onPagesShown,
  onUserScroll,
  renderPageOverlay,
  onPageTap,
  toolbarStart,
  toolbarEnd,
  actions,
  menuItems,
  children,
  incomplete,
  onReload,
  ref,
}: DocumentViewProps) {
  const pageCount = doc.numPages

  const rootRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const compact = useIsCompactReader()

  const [container, setContainer] = useState<Size | null>(null)
  const [sizes, setSizes] = useState<ReadonlyMap<number, Size>>(() => new Map())
  /** The scroll position follows from it, never the other way round. */
  const [position, setPosition] = useState<Position>(() => ({
    anchor: { page: initialPage, ratio: 0, offset: -PAGE_GAP },
    page: initialPage,
  }))
  /** Changes on every jump, so that jumping to the same place twice scrolls again. */
  const [jump, setJump] = useState(0)
  const [selectedPages, setSelectedPages] = useState<number[]>([])
  const [outline, setOutline] = useState<OutlineNode[]>([])
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [openPanels] = useState(() => new Set<() => void>())
  /** Finding the page of every chapter costs work, so only once somebody looks for a page. */
  const [chaptersWanted, setChaptersWanted] = useState(false)
  /** Zoom from a gesture. Not saved: the next book should not open enlarged. */
  const [gestureZoom, setGestureZoom] = useState<Zoom | null>(null)
  const [chrome, setChrome] = useState(SHOWN)
  const [focusMode, setFocusMode] = useState(false)
  const [origin, setOrigin] = useState<{
    from: Position
    target: number
  } | null>(null)
  const [hasFailedPage, setHasFailedPage] = useState(false)
  const devicePixelRatio = useDevicePixelRatio()
  const [maxCanvasPixels] = useState(() =>
    isTouchDevice() ? MAX_CANVAS_PIXELS_TOUCH : MAX_CANVAS_PIXELS,
  )

  const page = position.page
  // A page as wide as a desktop screen is too large to read; on a phone nothing else is legible.
  const baseZoom = preferences.zoom ?? (compact ? 'fit-width' : 'fit-page')
  const minZoom = useMemo(
    () => (container ? smallestZoom([defaultSize, ...sizes.values()], container) : 0),
    [container, defaultSize, sizes],
  )
  const wantedZoom = gestureZoom ?? baseZoom
  // Also for a saved zoom: it may come from a book with much larger pages.
  const zoom = typeof wantedZoom === 'number' ? clamp(wantedZoom, minZoom, MAX_ZOOM) : wantedZoom
  const layout = useMemo(
    () =>
      container && computeLayout(pageCount, (n) => sizes.get(n) ?? defaultSize, zoom, container),
    [container, pageCount, sizes, defaultSize, zoom],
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
  /** Horizontal part of a zoom around a point: that point of the page belongs at `viewportX`. */
  const focus = useRef<{ point: FocalPoint; viewportX: number } | null>(null)
  const lastScrollTop = useRef(0)
  /**
   * After a jump: where it led. The place asked for can be low on its page, with more of the next one
   * in view, so a first small scroll must not count as turning the page.
   */
  const jumpedTo = useRef<number | null>(null)

  const applyPosition = useEffectEvent((next: Layout, viewport: Size) => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const top = scrollTopFor(next, position.anchor, viewport.height)
    if (Math.abs(scroller.scrollTop - top) > 1) scroller.scrollTop = top
    ownScrollTop.current = scroller.scrollTop
    if (jumpedTo.current !== null) jumpedTo.current = scroller.scrollTop
    lastScrollTop.current = scroller.scrollTop
    if (focus.current) {
      const { point, viewportX } = focus.current
      focus.current = null
      const width = next.pages[point.page - 1].width
      scroller.scrollLeft = pageLeft(next, point.page) + point.x * width - viewportX
      scrollLeft.current = scroller.scrollLeft
    } else if (contentWidth.current && contentWidth.current !== next.width) {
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

  /** Reading on from the place of a jump means that the user stays there. */
  const forgetOrigin = (nextPage: number) => {
    if (origin && Math.abs(nextPage - origin.target) >= RETURN_RANGE) setOrigin(null)
  }

  const onScroll = () => {
    const scroller = scrollerRef.current
    if (!scroller || !layout || !container) return
    scrollLeft.current = scroller.scrollLeft
    const top = scroller.scrollTop
    if (ownScrollTop.current !== null && Math.abs(top - ownScrollTop.current) <= 1) return
    ownScrollTop.current = null
    onUserScroll?.()
    const stays =
      jumpedTo.current !== null && isStillAt(layout, jumpedTo.current, top, container.height)
    if (!stays) jumpedTo.current = null
    const nextPage = stays ? page : currentPageAt(layout, top, container.height)
    setPosition({ anchor: anchorAt(layout, top), page: nextPage })
    forgetOrigin(nextPage)

    // iOS bounces past both ends; that is not scrolling back.
    const inside = clamp(top, 0, Math.max(0, layout.height - container.height))
    const delta = inside - lastScrollTop.current
    lastScrollTop.current = inside
    if (delta !== 0) setChrome((old) => chromeAfterScroll(old, delta, inside <= PAGE_GAP))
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
      // A heading in the middle of a page must not end up under the floating controls.
      const covered = options.y ? rootRef.current?.querySelector('.agam-chrome-top') : null
      const offset = -PAGE_GAP - (covered?.clientHeight ?? 0)
      const anchor = { page: next, ratio: clamp(options.y ?? 0, 0, 1), offset }
      jumpedTo.current = 0 // known once it is applied
      setPosition({ anchor, page: next })
      setJump((count) => count + 1)
    },
    [pageCount],
  )
  /** Going to a page on request. A jump across the book offers the way back to where the user was reading. */
  const jumpTo = (target: number, options?: { y?: number }) => {
    const next = clampPage(target, pageCount)
    if (Math.abs(next - page) > 1) {
      // Looking around in several jumps still returns to the page before the first one.
      setOrigin((old) => ({ from: old?.from ?? position, target: next }))
    } else {
      forgetOrigin(next)
    }
    goToPage(next, options)
  }
  const jumpBack = () => {
    if (!origin) return
    setPosition(origin.from)
    setJump((count) => count + 1)
    setOrigin(null)
  }
  useImperativeHandle(ref, () => ({
    goToPage: (target, { offerReturn = false, ...options } = {}) =>
      (offerReturn ? jumpTo : goToPage)(target, options),
    hideControls: () => setChrome(HIDDEN),
    focusDocument: () => scrollerRef.current?.focus({ preventScroll: true }),
  }))

  const reportPage = useEffectEvent((current: number) => onPageChange?.(current, pageCount))
  const reportedPage = useRef(initialPage)
  useEffect(() => {
    if (reportedPage.current === page) return
    reportedPage.current = page
    reportPage(page)
  }, [page])

  const viewTop = layout && container && scrollTopFor(layout, position.anchor, container.height)
  // As text, so that scrolling within the same pages reports nothing.
  const shown = viewTop === null ? '' : shownPages(layout!, viewTop, container!.height).join()
  const reportShown = useEffectEvent((pages: string) =>
    onPagesShown?.(pages ? pages.split(',').map(Number) : []),
  )
  useEffect(() => reportShown(shown), [shown])
  useEffect(() => () => reportShown(''), [])

  const effectiveZoom = layout ? layout.pages[page - 1].scale / CSS_PX_PER_POINT : 1

  const changeZoom = (next: Zoom) => {
    setGestureZoom(null)
    onPreferencesChange({ zoom: next })
  }

  const run = (action: ReaderAction) => {
    switch (action) {
      case 'next-page':
        return jumpTo(page + 1)
      case 'previous-page':
        return jumpTo(page - 1)
      case 'first-page':
        return jumpTo(1)
      case 'last-page':
        return jumpTo(pageCount)
      case 'zoom-in':
        return changeZoom(stepZoom(effectiveZoom, 1, minZoom))
      case 'zoom-out':
        return changeZoom(stepZoom(effectiveZoom, -1, minZoom))
      case 'fit-width':
        return changeZoom('fit-width')
      case 'toggle-focus':
        return compact ? setChrome(chrome.visible ? HIDDEN : SHOWN) : setFocusMode(!focusMode)
    }
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === 'Escape' && focusMode && !event.defaultPrevented) return setFocusMode(false)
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
      scroller.focus({
        preventScroll: true,
        focusVisible: false,
      } as FocusOptions)
    }
  }, [])

  const canPanSideways = layout !== null && container !== null && layout.width > container.width

  // ---- Gestures -----------------------------------------------------------------------------

  /** Zoom keeping `point` of the document at (`x`, `y`) in the view. */
  const zoomAround = (point: FocalPoint, x: number, y: number, next: Zoom) => {
    focus.current = { point, viewportX: x }
    setGestureZoom(next)
    setPosition((old) => ({
      ...old,
      anchor: { page: point.page, ratio: point.y, offset: -y },
    }))
    setJump((count) => count + 1) // also moves when only the fingers' midpoint did
  }
  const zoomAt = (x: number, y: number) => {
    const scroller = scrollerRef.current
    if (!layout || !container || !scroller) return null
    const scroll = { left: scroller.scrollLeft, top: scroller.scrollTop }
    const point = focalPointAt(layout, scroll, x, y)
    const size = sizes.get(point.page) ?? defaultSize
    const fit = (mode: 'fit-width' | 'fit-page') =>
      pageScale(size, mode, container) / CSS_PX_PER_POINT
    return {
      point,
      zoom: layout.pages[point.page - 1].scale / CSS_PX_PER_POINT,
      fitWidth: fit('fit-width'),
      fitPage: fit('fit-page'),
    }
  }
  const pinch = useRef<ReturnType<typeof zoomAt>>(null)
  const isFitWidth = (value: number, fitWidth: number) =>
    Math.abs(value / fitWidth - 1) <= SNAP_TO_FIT

  const onPinchStart = useEffectEvent((x: number, y: number) => {
    pinch.current = zoomAt(x, y)
  })
  const onPinch = useEffectEvent((x: number, y: number, ratio: number) => {
    if (!pinch.current) return
    const { point, zoom: from, fitWidth, fitPage } = pinch.current
    // Fingers stop at the fitted page; only the buttons and the wheel go down to `minZoom`. A page
    // that is already smaller must not jump to the fitted size.
    const smallest = Math.min(fitWidth, fitPage, from)
    zoomAround(point, x, y, clamp(from * ratio, smallest, MAX_ZOOM))
  })
  const onPinchEnd = useEffectEvent(() => {
    const fitWidth = pinch.current?.fitWidth
    pinch.current = null
    if (fitWidth && typeof gestureZoom === 'number' && isFitWidth(gestureZoom, fitWidth)) {
      setGestureZoom('fit-width')
    }
  })
  const onWheelZoom = useEffectEvent((x: number, y: number, ratio: number) => {
    const at = zoomAt(x, y)
    if (at) zoomAround(at.point, x, y, clamp(at.zoom * ratio, minZoom, MAX_ZOOM))
  })
  const onDoubleTap = useEffectEvent((x: number, y: number) => {
    const at = zoomAt(x, y)
    if (!at) return
    const normal = typeof baseZoom === 'number' ? 'fit-width' : baseZoom
    const size = normal === 'fit-width' ? at.fitWidth : at.fitPage
    const enlarged = at.zoom > size * (1 + SNAP_TO_FIT)
    const next = enlarged ? normal : Math.min(size * DOUBLE_TAP_ZOOM, MAX_ZOOM)
    zoomAround(at.point, x, y, next)
  })
  const onTap = useEffectEvent((x: number, y: number) => {
    const scroller = scrollerRef.current
    const scroll = scroller && { left: scroller.scrollLeft, top: scroller.scrollTop }
    const point = layout && scroll && pagePointAt(layout, scroll, x, y)
    if (point && onPageTap?.(point)) return
    if (compact) setChrome((old) => (old.visible ? HIDDEN : SHOWN))
    // Without a pointer to hover the top edge, a tap is the way out.
    else if (focusMode && isTouchDevice()) setFocusMode(false)
  })
  const onSwipe = useEffectEvent((action: ReaderAction) => run(action))
  const canPan = useEffectEvent(() => canPanSideways)
  useEffect(() => {
    if (!scrollerRef.current) return
    return trackGestures(scrollerRef.current, {
      onSwipe: (action) => onSwipe(action),
      onTap: (x, y) => onTap(x, y),
      onDoubleTap: (x, y) => onDoubleTap(x, y),
      onPinchStart: (x, y) => onPinchStart(x, y),
      onPinch: (x, y, ratio) => onPinch(x, y, ratio),
      onPinchEnd: () => onPinchEnd(),
      onWheelZoom: (x, y, ratio) => onWheelZoom(x, y, ratio),
      canPanSideways: () => canPan(),
    })
  }, [])

  // ---- Text selection, outline, failures ----------------------------------------------------

  useEffect(() => {
    if (!scrollerRef.current) return
    return trackTextSelection(scrollerRef.current, (pages) => {
      setSelectedPages((old) => (String(old) === String(pages) ? old : pages))
      // Selecting is about the text: free the page, also for the system's own menu.
      if (pages.length > 0) setChrome(HIDDEN)
    })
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

  const outlinePages = useOutlinePages(doc, outline, chaptersWanted)
  const toggleOutline = () => {
    setChaptersWanted(true)
    setOutlineOpen(!outlineOpen)
  }
  const onOutlineSelect = async (item: OutlineNode) => {
    const target = await resolveDestination(doc, item.dest)
    if (!target) return
    jumpTo(target.page, { y: target.y })
    if (compact) setOutlineOpen(false) // the sheet covers the page
  }
  const focusDocument = () => scrollerRef.current?.focus({ preventScroll: true })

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
    // Unmounting an end of the text selection would drop the selection; without the pages in
    // between, their text would be missing from it.
    const from = Math.min(...selectedPages)
    const span = selectedPages.length > 0 ? Math.max(...selectedPages) - from + 1 : 0
    const selected =
      span <= MAX_SELECTED_PAGES
        ? Array.from({ length: span }, (_, index) => from + index)
        : selectedPages
    const pinned = selected.filter((n) => n < first || n > last)
    mounted = [...mounted, ...pinned].sort((a, b) => a - b)
  }

  const controls: ChromeProps = {
    title,
    page,
    pageCount,
    onGoToPage: jumpTo,
    returnPage: origin && origin.from.page !== page ? origin.from.page : null,
    onReturn: jumpBack,
    display: {
      theme: preferences.theme,
      zoom,
      onThemeChange: (next) => onPreferencesChange({ theme: next }),
      onZoomChange: changeZoom,
    },
    hasOutline: outline.length > 0,
    outlineOpen,
    onToggleOutline: toggleOutline,
    start: toolbarStart,
    end: toolbarEnd,
    actions,
    menuItems,
  }

  return (
    <div ref={rootRef} className="agam-document">
      {compact ? (
        <MobileChrome
          {...controls}
          visible={chrome.visible}
          onShow={() => setChrome(SHOWN)}
          chapterAt={(target) => chapterAt(outlinePages, target)?.title.trim() || null}
          onScrub={() => setChaptersWanted(true)}
        />
      ) : (
        <DesktopBar
          {...controls}
          effectiveZoom={effectiveZoom}
          smallestZoom={minZoom}
          onStepZoom={(direction) => run(direction === 1 ? 'zoom-in' : 'zoom-out')}
          focusMode={focusMode}
          onToggleFocusMode={() => setFocusMode(!focusMode)}
          onFocusDocument={focusDocument}
        />
      )}
      {(incomplete || hasFailedPage) && (
        <div className="agam-float agam-banner" role="alert">
          <span>Sebagian halaman gagal dimuat.</span>
          <Button size="sm" onClick={reload}>
            Muat ulang
          </Button>
        </div>
      )}
      <div className="agam-body" data-focus-mode={!compact && focusMode}>
        <OpenPanelsContext value={openPanels}>
          <OutlinePanel
            open={outlineOpen}
            items={outline}
            pages={outlinePages}
            current={chapterAt(outlinePages, page)}
            onSelect={(item) => void onOutlineSelect(item)}
            onClose={() => setOutlineOpen(false)}
            onFocusDocument={focusDocument}
          />
          <div
            ref={scrollerRef}
            className="agam-scroller"
            role="region"
            aria-label="Isi dokumen"
            tabIndex={0}
            // Pinching and double tapping are handled by `trackGestures`.
            style={{ touchAction: canPanSideways ? 'pan-x pan-y' : 'pan-y' }}
            onScroll={onScroll}
          >
            {layout && (
              <div
                className="agam-content"
                data-page-count={pageCount}
                style={{ width: layout.width, height: layout.height }}
              >
                {mounted.map((n) => {
                  const box = layout.pages[n - 1]
                  return (
                    <PageView
                      key={n}
                      pdfjs={pdfjs}
                      doc={doc}
                      pageNumber={n}
                      box={box}
                      left={pageLeft(layout, n)}
                      devicePixelRatio={devicePixelRatio}
                      maxCanvasPixels={maxCanvasPixels}
                      theme={theme}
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
          {children}
        </OpenPanelsContext>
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
