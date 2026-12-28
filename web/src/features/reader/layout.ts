/**
 * Pure geometry for the virtualized, continuously scrolling reader. All lengths are CSS px;
 * page sizes are given at scale 1 (1 PDF point = 1 px). Page numbers are 1-based.
 */
export interface Size {
  width: number
  height: number
}

export type FitMode = 'fit-width' | 'fit-page'
/** A fit mode, or a fixed zoom factor where 1 = 100% (96 CSS px per PDF inch). */
export type Zoom = FitMode | number

export const CSS_PX_PER_POINT = 96 / 72
/** Pages that are still too large at this zoom go further down, see `smallestZoom`. */
export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 5
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5]
export const PAGE_GAP = 12

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

export function clampPage(page: number, pageCount: number): number {
  return Number.isFinite(page) ? clamp(Math.round(page), 1, Math.max(pageCount, 1)) : 1
}

/** Next zoom step above/below the zoom currently on screen (which may come from a fit mode). */
export function stepZoom(current: number, direction: 1 | -1, smallest = MIN_ZOOM): number {
  const epsilon = 0.005
  const next =
    direction === 1
      ? ZOOM_STEPS.find((step) => step > current + epsilon)
      : ZOOM_STEPS.findLast((step) => step < current - epsilon)
  return next ?? (direction === 1 ? MAX_ZOOM : smallest)
}

/** CSS px per PDF point below which even a poster would not be readable. */
const MIN_SCALE = 0.05

/**
 * CSS px per PDF point for one page. Fit modes are per page, so mixed page sizes all fit. A fixed
 * zoom is the same for every page; callers keep it above `smallestZoom`.
 */
export function pageScale(size: Size, zoom: Zoom, container: Size): number {
  if (typeof zoom === 'number') {
    return clamp(zoom * CSS_PX_PER_POINT, MIN_SCALE, MAX_ZOOM * CSS_PX_PER_POINT)
  }
  // On phones the page is the interface: it goes from edge to edge.
  const margin = container.width >= 640 ? PAGE_GAP : 0
  const byWidth = (container.width - 2 * margin) / size.width
  const scale =
    zoom === 'fit-width'
      ? byWidth
      : Math.min(byWidth, (container.height - 2 * PAGE_GAP) / size.height)
  return clamp(scale, MIN_SCALE, MAX_ZOOM * CSS_PX_PER_POINT)
}

/** Lower zoom limit of a document: every page can at least be seen whole. */
export function smallestZoom(sizes: Iterable<Size>, container: Size): number {
  let smallest = MIN_ZOOM
  for (const size of sizes) {
    const fit = Math.min(
      pageScale(size, 'fit-width', container),
      pageScale(size, 'fit-page', container),
    )
    smallest = Math.min(smallest, fit / CSS_PX_PER_POINT)
  }
  return smallest
}

export interface PageBox extends Size {
  top: number
  scale: number
}

export interface Layout {
  pages: PageBox[]
  /** Size of the scrollable content. */
  width: number
  height: number
}

export function computeLayout(
  pageCount: number,
  sizeOf: (page: number) => Size,
  zoom: Zoom,
  container: Size,
): Layout {
  const pages: PageBox[] = []
  let top = PAGE_GAP
  let widest = 0
  for (let page = 1; page <= pageCount; page++) {
    const size = sizeOf(page)
    const scale = pageScale(size, zoom, container)
    // Whole CSS px: canvas, text layer and overlay then share one exact, unblurred box.
    const width = Math.max(1, Math.floor(size.width * scale))
    const height = Math.max(1, Math.floor(size.height * scale))
    pages.push({ top, width, height, scale })
    top += height + PAGE_GAP
    widest = Math.max(widest, width)
  }
  return { pages, width: Math.max(widest, container.width), height: top }
}

/** Index of the last page whose top is at or above `y` (0 when `y` is above every page). */
function indexAt(layout: Layout, y: number): number {
  let low = 0
  let high = layout.pages.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (layout.pages[mid].top <= y) low = mid
    else high = mid - 1
  }
  return low
}

export interface PageRange {
  first: number
  last: number
}

/** Pages that intersect the viewport, plus `overscan` pages on each side. */
export function visiblePages(
  layout: Layout,
  scrollTop: number,
  viewportHeight: number,
  overscan = 0,
): PageRange {
  let first = indexAt(layout, scrollTop)
  const box = layout.pages[first]
  const last = indexAt(layout, scrollTop + viewportHeight - 1)
  if (first < last && box.top + box.height <= scrollTop) first++
  return {
    first: Math.max(1, first + 1 - overscan),
    last: Math.min(layout.pages.length, last + 1 + overscan),
  }
}

/** The page being read: the most visible one, the topmost on ties, the last one at the very end. */
export function currentPageAt(layout: Layout, scrollTop: number, viewportHeight: number): number {
  const maxScroll = layout.height - viewportHeight
  if (maxScroll > 1 && scrollTop >= maxScroll - 1) return layout.pages.length
  const { first, last } = visiblePages(layout, scrollTop, viewportHeight)
  let best = first
  let bestShare = 0
  for (let page = first; page <= last; page++) {
    const { top, height } = layout.pages[page - 1]
    const visible = Math.min(top + height, scrollTop + viewportHeight) - Math.max(top, scrollTop)
    const share = visible / Math.min(height, viewportHeight)
    if (share > bestShare + 0.001) {
      best = page
      bestShare = share
    }
  }
  return best
}

/** The pages of which at least half is visible, or which fill at least half of the view. */
export function shownPages(layout: Layout, scrollTop: number, viewportHeight: number): number[] {
  const { first, last } = visiblePages(layout, scrollTop, viewportHeight)
  return Array.from({ length: last - first + 1 }, (_, index) => first + index).filter((page) => {
    const { top, height } = layout.pages[page - 1]
    const visible = Math.min(top + height, scrollTop + viewportHeight) - Math.max(top, scrollTop)
    return visible >= Math.min(height, viewportHeight) / 2
  })
}

/** Of the view: scrolling less than this after a jump is only adjusting the view. */
const STAY_SHARE = 0.25

/** Whether the user, scrolled from `from` to `to`, still is at the place that a jump led to. */
export function isStillAt(layout: Layout, from: number, to: number, viewportHeight: number): boolean {
  const end = layout.height - viewportHeight - 1
  // Down to the very end is reading on, unless the jump could not get any further itself.
  if (to >= end && from < end) return false
  return Math.abs(to - from) < viewportHeight * STAY_SHARE
}

/** A document position that survives zoom, resize and late discovery of page sizes. */
export interface Anchor {
  page: number
  /** Position within the page, 0 (top) to 1 (bottom). */
  ratio: number
  /** Fixed px offset, used for the gap above a page. */
  offset: number
}

export function anchorAt(layout: Layout, scrollTop: number): Anchor {
  const index = indexAt(layout, scrollTop)
  const { top, height } = layout.pages[index]
  if (scrollTop < top) return { page: index + 1, ratio: 0, offset: scrollTop - top }
  const inside = Math.min(scrollTop - top, height)
  return {
    page: index + 1,
    ratio: inside / height,
    offset: scrollTop - top - inside,
  }
}

export function anchorTop(layout: Layout, anchor: Anchor): number {
  const { top, height } = layout.pages[clampPage(anchor.page, layout.pages.length) - 1]
  return Math.max(0, top + anchor.ratio * height + anchor.offset)
}

/** A point on a page, as fractions of its box, that zooming keeps in place on screen. */
export interface FocalPoint {
  page: number
  x: number
  y: number
}

/** The page is centred when it is narrower than the content. */
export function pageLeft(layout: Layout, page: number): number {
  return Math.floor((layout.width - layout.pages[page - 1].width) / 2)
}

/** The point of the document at (`x`, `y`) in the viewport; in a gap, the nearest page edge. */
export function focalPointAt(
  layout: Layout,
  scroll: { left: number; top: number },
  x: number,
  y: number,
): FocalPoint {
  const page = indexAt(layout, scroll.top + y) + 1
  const box = layout.pages[page - 1]
  return {
    page,
    x: clamp((scroll.left + x - pageLeft(layout, page)) / box.width, 0, 1),
    y: clamp((scroll.top + y - box.top) / box.height, 0, 1),
  }
}

/** A point on a page as fractions of its box, together with the size of that box in CSS px. */
export interface PagePoint extends FocalPoint, Size {}

/** The point of a page at (`x`, `y`) in the viewport, or null next to and between pages. */
export function pagePointAt(
  layout: Layout,
  scroll: { left: number; top: number },
  x: number,
  y: number,
): PagePoint | null {
  const page = indexAt(layout, scroll.top + y) + 1
  const { top, width, height } = layout.pages[page - 1]
  const inPage = {
    x: (scroll.left + x - pageLeft(layout, page)) / width,
    y: (scroll.top + y - top) / height,
  }
  const inside = Math.min(inPage.x, inPage.y) >= 0 && Math.max(inPage.x, inPage.y) <= 1
  return inside ? { page, ...inPage, width, height } : null
}

/** Browsers silently blank canvases above these limits (iOS Safari: 16.7 M px per canvas). */
export const MAX_CANVAS_SIDE = 8192
export const MAX_CANVAS_PIXELS = 4096 * 4096
/** Phones and tablets have a small total canvas budget, so stay well below the hard limit. */
export const MAX_CANVAS_PIXELS_TOUCH = 5 * 1024 * 1024

/** Backing-store size for a page box: full device resolution unless that exceeds the limits. */
export function canvasSize(box: Size, devicePixelRatio: number, maxPixels: number): Size {
  const ratio = Math.min(
    devicePixelRatio,
    Math.sqrt(maxPixels / (box.width * box.height)),
    MAX_CANVAS_SIDE / Math.max(box.width, box.height),
  )
  return {
    width: Math.max(1, Math.floor(box.width * ratio)),
    height: Math.max(1, Math.floor(box.height * ratio)),
  }
}
