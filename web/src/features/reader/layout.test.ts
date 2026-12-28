import { describe, expect, it } from 'vitest'
import {
  anchorAt,
  anchorTop,
  canvasSize,
  clampPage,
  computeLayout,
  currentPageAt,
  MAX_CANVAS_PIXELS,
  MAX_CANVAS_SIDE,
  PAGE_GAP,
  stepZoom,
  visiblePages,
  type Size,
  focalPointAt,
  isStillAt,
  pageLeft,
  pagePointAt,
  shownPages,
  type Zoom,
} from './layout'

const letter: Size = { width: 612, height: 792 }
const landscape: Size = { width: 792, height: 612 }
const view: Size = { width: 1000, height: 800 }

describe('computeLayout', () => {
  it('fits every page to the width, also when page sizes differ', () => {
    const layout = computeLayout(4, (n) => (n === 2 ? landscape : letter), 'fit-width', view)
    for (const page of layout.pages) expect(page.width).toBeCloseTo(view.width - 2 * PAGE_GAP, -1)
    expect(layout.width).toBe(view.width)
  })

  it('fits a whole page into the view', () => {
    const [page] = computeLayout(1, () => letter, 'fit-page', view).pages
    expect(page.height).toBeLessThanOrEqual(view.height - 2 * PAGE_GAP)
    expect(page.width).toBeLessThanOrEqual(view.width)
  })

  it('uses 96 CSS px per inch at 100%', () => {
    expect(computeLayout(1, () => letter, 1, view).pages[0]).toMatchObject({
      width: 816,
      height: 1056,
    })
  })
})

describe('virtualization', () => {
  const layout = computeLayout(320, () => letter, 'fit-width', view)

  it('needs only a few pages at any scroll position', () => {
    for (let top = 0; top < layout.height - view.height; top += 977) {
      const { first, last } = visiblePages(layout, top, view.height, 1)
      expect(last - first + 1).toBeLessThanOrEqual(4)
      const current = currentPageAt(layout, top, view.height)
      expect(current).toBeGreaterThanOrEqual(first)
      expect(current).toBeLessThanOrEqual(last)
    }
  })

  it('reaches the last page at the very end, even when it is a short one', () => {
    const short = computeLayout(9, (n) => (n === 9 ? { width: 612, height: 40 } : letter), 1, view)
    expect(currentPageAt(short, short.height - view.height, view.height)).toBe(9)
  })

  it('takes the topmost page when several are fully visible', () => {
    const small = computeLayout(20, () => letter, 0.25, view)
    expect(currentPageAt(small, small.pages[4].top - PAGE_GAP, view.height)).toBe(5)
  })

  it('shows the pages of which half is in view, or that fill half of it', () => {
    const wide = computeLayout(9, () => letter, 'fit-width', view) // higher than the view
    const top = (page: number) => wide.pages[page - 1].top
    expect(shownPages(wide, top(3), view.height)).toEqual([3])
    // In the middle of a page that never fits.
    expect(shownPages(wide, top(3) + 200, view.height)).toEqual([3])
    expect(shownPages(wide, top(4) - 0.45 * view.height, view.height)).toEqual([4])
    expect(shownPages(wide, top(4) - 0.55 * view.height, view.height)).toEqual([3])
    const whole = computeLayout(9, () => letter, 'fit-page', view)
    expect(shownPages(whole, whole.pages[2].top - PAGE_GAP, view.height)).toEqual([3])
    // Enlarged, and moved to the side.
    const large = computeLayout(9, () => letter, 4, view)
    expect(shownPages(large, large.pages[2].top + 900, view.height)).toEqual([3])
    const small = computeLayout(20, () => letter, 0.25, view)
    expect(shownPages(small, small.pages[4].top - PAGE_GAP, view.height)).toEqual([5, 6, 7])
  })

  it('stays at the place of a jump while the view is only adjusted', () => {
    const layout = computeLayout(9, () => letter, 'fit-width', view)
    const { top, height } = layout.pages[4]
    const low = top + 0.8 * height
    expect(currentPageAt(layout, low + 1, view.height)).toBe(6) // more of it is in view
    expect(isStillAt(layout, low, low + 20, view.height)).toBe(true)
    expect(isStillAt(layout, low, low - 20, view.height)).toBe(true)
    expect(isStillAt(layout, low, low + view.height / 2, view.height)).toBe(false)
  })

  it('leaves the place of a jump at the very end, unless the jump led there', () => {
    const layout = computeLayout(9, () => letter, 'fit-width', view)
    const end = layout.height - view.height
    expect(isStillAt(layout, end - 30, end, view.height)).toBe(false)
    expect(isStillAt(layout, end, end - 5, view.height)).toBe(true)
    expect(isStillAt(layout, end, end, view.height)).toBe(true)
  })
})

describe('anchor', () => {
  const before = computeLayout(50, () => letter, 'fit-width', view)

  it('keeps the position within the page across zoom, resize and size discovery', () => {
    const top = before.pages[29].top + 0.4 * before.pages[29].height
    const anchor = anchorAt(before, top)
    for (const after of [
      computeLayout(50, () => letter, 3, view),
      computeLayout(50, () => letter, 'fit-width', { width: 360, height: 640 }),
      computeLayout(50, (n) => (n < 10 ? landscape : letter), 'fit-width', view),
    ]) {
      const page = after.pages[29]
      expect((anchorTop(after, anchor) - page.top) / page.height).toBeCloseTo(0.4, 5)
    }
  })

  it('round-trips every scroll position, including the gaps between pages', () => {
    for (let top = 0; top < 4000; top += 7) {
      expect(anchorTop(before, anchorAt(before, top))).toBeCloseTo(top, 6)
    }
  })
})

describe('zoom and page numbers', () => {
  it('steps from a fit zoom to the neighbouring step and stops at the limits', () => {
    expect(stepZoom(1.19, 1)).toBe(1.25)
    expect(stepZoom(1.19, -1)).toBe(1)
    expect(stepZoom(1, 1)).toBe(1.25)
    expect(stepZoom(5, 1)).toBe(5)
    expect(stepZoom(0.25, -1)).toBe(0.25)
  })

  it('clamps page numbers', () => {
    expect([0, -3, 7, 999, NaN].map((page) => clampPage(page, 10))).toEqual([1, 1, 7, 10, 1])
  })
})

describe('canvasSize', () => {
  it('uses the full device resolution when possible', () => {
    expect(canvasSize({ width: 360, height: 480 }, 3, MAX_CANVAS_PIXELS)).toEqual({
      width: 1080,
      height: 1440,
    })
  })

  it.each([
    [4080, 5280],
    [100, 60000],
    [60000, 100],
  ])('stays within browser limits for %i×%i', (width, height) => {
    const size = canvasSize({ width, height }, 3, MAX_CANVAS_PIXELS)
    expect(size.width * size.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS)
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(MAX_CANVAS_SIDE)
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(1)
  })
})

describe('focalPointAt', () => {
  it('finds the point again after zooming', () => {
    const viewport = { width: 360, height: 640 }
    const at = (zoom: Zoom) => computeLayout(9, () => letter, zoom, viewport)
    const [before, after] = [at('fit-width'), at(2)]
    const scroll = { left: 0, top: before.pages[3].top + 50 }
    const point = focalPointAt(before, scroll, 90, 100)
    expect(point.page).toBe(4)
    const top = anchorTop(after, {
      page: point.page,
      ratio: point.y,
      offset: -100,
    })
    const left = pageLeft(after, point.page) + point.x * after.pages[3].width - 90
    const again = focalPointAt(after, { left, top }, 90, 100)
    expect(again.page).toBe(4)
    expect(again.x).toBeCloseTo(point.x)
    expect(again.y).toBeCloseTo(point.y)
  })

  it('stays on the page when pointing next to it', () => {
    const layout = computeLayout(2, () => letter, 0.25, {
      width: 1000,
      height: 640,
    })
    expect(focalPointAt(layout, { left: 0, top: 0 }, 5, 0)).toEqual({
      page: 1,
      x: 0,
      y: 0,
    })
  })
})

describe('pagePointAt', () => {
  const size = { width: 600, height: 800 }
  const layout = computeLayout(3, () => size, 'fit-width', { width: 1000, height: 700 })
  const { top, width, height } = layout.pages[1]

  it('gives fractions of the page under the point', () => {
    const scroll = { left: 0, top }
    const point = pagePointAt(layout, scroll, pageLeft(layout, 2) + width / 4, height / 2)
    expect(point).toEqual({ page: 2, x: 0.25, y: 0.5, width, height })
  })

  it('finds nothing next to and between pages', () => {
    expect(pagePointAt(layout, { left: 0, top }, 2, 50)).toBeNull()
    expect(pagePointAt(layout, { left: 0, top: top - PAGE_GAP / 2 }, 500, 0)).toBeNull()
  })
})
