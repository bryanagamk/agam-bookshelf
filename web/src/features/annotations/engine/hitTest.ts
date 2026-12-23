import type { PagePoint } from '@/features/reader'
import type { Rect } from './rects'

interface Hittable {
  page: number
  rects: readonly Rect[]
}

/** Lines are thinner than a finger. */
const REACH = 6

/**
 * The highlight at a point. By coordinates, because elements that catch the pointer would also
 * keep the text underneath from being selected. Of overlapping highlights the smallest wins,
 * otherwise one inside another could never be reached; then the last one.
 */
export function highlightAt<T extends Hittable>(
  highlights: readonly T[],
  { page, x, y, width, height }: PagePoint,
): T | null {
  let best: T | null = null
  let bestDistance = REACH
  let bestArea = Infinity
  for (const highlight of highlights) {
    if (highlight.page !== page) continue
    let distance = Infinity
    let area = 0
    for (const [left, top, w, h] of highlight.rects) {
      const dx = Math.max(left - x, 0, x - left - w) * width
      const dy = Math.max(top - y, 0, y - top - h) * height
      distance = Math.min(distance, Math.hypot(dx, dy))
      area += w * h
    }
    if (distance > bestDistance || (distance === bestDistance && area > bestArea)) continue
    best = highlight
    bestDistance = distance
    bestArea = area
  }
  return best
}
