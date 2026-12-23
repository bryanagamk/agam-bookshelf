/** `[x, y, w, h]` as fractions (0–1) of the page box, origin top-left; the API's `Rect`. */
export type Rect = [x: number, y: number, w: number, h: number]

export interface Edges {
  left: number
  top: number
  right: number
  bottom: number
}

/** Box of a piece of text on screen. `vertical`: its line runs up or down, as on a turned page. */
export interface TextBox extends Edges {
  vertical: boolean
}

/** A gap wider than this many line heights separates columns or table cells. */
const MAX_GAP = 1.5
/** Text more than this many times taller, such as a drop cap, is not part of the same line. */
const MAX_SIZE_RATIO = 2

/** Extent along the direction of the line, and across it. */
const along = (box: TextBox) => (box.vertical ? [box.top, box.bottom] : [box.left, box.right])
const across = (box: TextBox) => (box.vertical ? [box.left, box.right] : [box.top, box.bottom])
const overlap = (a: number[], b: number[]) => Math.min(a[1], b[1]) - Math.max(a[0], b[0])

function onSameLine(a: TextBox, b: TextBox): boolean {
  if (a.vertical !== b.vertical) return false
  const sizes = [across(a), across(b)].map(([from, to]) => to - from)
  const size = Math.min(...sizes)
  if (Math.max(...sizes) > size * MAX_SIZE_RATIO) return false
  return overlap(across(a), across(b)) > size / 2 && -overlap(along(a), along(b)) < size * MAX_GAP
}

/** One box per line of text, in reading order, without overlap between lines. */
export function mergeLines(boxes: readonly TextBox[]): TextBox[] {
  const lines: TextBox[] = []
  for (const box of boxes) {
    const line = lines.findLast((other) => onSameLine(other, box))
    if (!line) {
      lines.push({ ...box })
      continue
    }
    line.left = Math.min(line.left, box.left)
    line.top = Math.min(line.top, box.top)
    line.right = Math.max(line.right, box.right)
    line.bottom = Math.max(line.bottom, box.bottom)
  }
  // Lines set tighter than their font size overlap; each gives up half of the shared strip.
  lines.forEach((a, index) => {
    for (const b of lines.slice(index + 1)) {
      if (a.vertical !== b.vertical) continue
      if (overlap(along(a), along(b)) <= 0 || overlap(across(a), across(b)) <= 0) continue
      const [start, end] = a.vertical ? (['left', 'right'] as const) : (['top', 'bottom'] as const)
      const [first, second] = a[start] <= b[start] ? [a, b] : [b, a]
      const middle = (Math.min(first[end], second[end]) + second[start]) / 2
      first[end] = middle
      second[start] = middle
    }
  })
  return lines
}

const round = (value: number) => Math.round(value * 1e6) / 1e6

/** Fractions of the page box; what lies outside the page is cut off. */
export function normalizeRects(boxes: readonly Edges[], page: Edges): Rect[] {
  const unit = (value: number, from: number, to: number) =>
    round(Math.min(1, Math.max(0, (value - from) / (to - from))))
  return boxes.flatMap((box): Rect[] => {
    const x = unit(box.left, page.left, page.right)
    const y = unit(box.top, page.top, page.bottom)
    const w = round(unit(box.right, page.left, page.right) - x)
    const h = round(unit(box.bottom, page.top, page.bottom) - y)
    return w > 0 && h > 0 ? [[x, y, w, h]] : []
  })
}
