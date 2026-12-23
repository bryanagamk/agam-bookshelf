import { describe, expect, it } from 'vitest'
import { mergeLines, normalizeRects, type Rect, type TextBox } from './rects'

const box = (left: number, top: number, right: number, bottom: number, vertical = false): TextBox => ({
  left,
  top,
  right,
  bottom,
  vertical,
})

describe('mergeLines', () => {
  it('gives one box per line, also with pieces of different height', () => {
    const lines = mergeLines([
      box(50, 0, 100, 10),
      box(102, 0, 150, 10),
      box(150, -2, 156, 4), // superscript
      box(0, 14, 80, 24),
      box(80, 14, 90, 24),
    ])
    expect(lines).toEqual([box(50, -2, 156, 10), box(0, 14, 90, 24)])
  })

  it('keeps columns, table cells and drop caps apart', () => {
    const pieces = [box(0, 0, 100, 10), box(130, 0, 200, 10)]
    expect(mergeLines(pieces)).toEqual(pieces)
    const dropCap = [box(0, 0, 30, 36), box(31, 0, 200, 10), box(31, 13, 200, 23)]
    expect(mergeLines(dropCap)).toEqual(dropCap)
  })

  it('splits the strip that tightly set lines share', () => {
    const lines = mergeLines([box(0, 0, 100, 12), box(0, 10, 100, 22), box(0, 20, 50, 32)])
    expect(lines.map(({ top, bottom }) => [top, bottom])).toEqual([
      [0, 11],
      [11, 21],
      [21, 32],
    ])
  })

  it('merges along the line on a turned page', () => {
    const lines = mergeLines([
      box(20, 0, 30, 50, true),
      box(20, 52, 30, 90, true),
      box(6, 0, 16, 40, true),
    ])
    expect(lines).toEqual([box(20, 0, 30, 90, true), box(6, 0, 16, 40, true)])
  })
})

describe('normalizeRects', () => {
  const page = box(100, 200, 700, 1000)

  it('is independent of zoom and of the place on screen', () => {
    const at = (zoom: number, x: number, y: number) =>
      normalizeRects(
        [box(x + 60 * zoom, y + 80 * zoom, x + 300 * zoom, y + 96 * zoom)],
        box(x, y, x + 600 * zoom, y + 800 * zoom),
      )
    expect(at(1, 100, 200)).toEqual([[0.1, 0.1, 0.4, 0.02]])
    expect(at(2.5, -40, -900)).toEqual(at(1, 100, 200))
  })

  it('stays on the page and drops what lies outside', () => {
    const rects = normalizeRects([box(650, 990, 720, 1010), box(0, 0, 50, 50)], page)
    expect(rects).toHaveLength(1)
    const [x, y, w, h] = rects[0] as Rect
    expect(x + w).toBeLessThanOrEqual(1 + 1e-9)
    expect(y + h).toBeLessThanOrEqual(1 + 1e-9)
  })
})
