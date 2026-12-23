import type { Rect } from './rects'

interface Placed {
  page: number
  rects: readonly Rect[]
}

/** Boxes of neighbouring lines and words touch a little without sharing any text. */
const MIN_HEIGHT = 0.5
const MIN_WIDTH = 0.005

/** Whether two highlights share some text. */
export function overlaps(a: Placed, b: Placed): boolean {
  if (a.page !== b.page) return false
  return a.rects.some(([ax, ay, aw, ah]) =>
    b.rects.some(([bx, by, bw, bh]) => {
      const width = Math.min(ax + aw, bx + bw) - Math.max(ax, bx)
      const height = Math.min(ay + ah, by + bh) - Math.max(ay, by)
      return width > MIN_WIDTH && height > MIN_HEIGHT * Math.min(ah, bh)
    }),
  )
}
