import { expect, it } from 'vitest'
import type { PageOverlayContext } from '@/features/reader'
import type { Rect } from './engine/rects'
import { marginMark, turnAt } from './text-geometry'

const [WIDTH, HEIGHT] = [400, 600]
const at = ([x, y, w, h]: Rect) => () => new DOMRect(x * WIDTH, y * HEIGHT, w * WIDTH, h * HEIGHT)

type Piece = Rect | { rect: Rect; rotate: number }

function page(rotation: number, pieces: Piece[]): PageOverlayContext {
  const textLayer = document.createElement('div')
  textLayer.getBoundingClientRect = at([0, 0, 1, 1])
  for (const piece of pieces) {
    const span = document.createElement('span')
    const rect = 'rect' in piece ? piece.rect : piece
    if ('rect' in piece) span.style.setProperty('--rotate', `${piece.rotate}deg`)
    span.textContent = 'teks'
    span.getBoundingClientRect = at(rect)
    textLayer.append(span)
  }
  return {
    ...{ textLayerStatus: 'ready', textLayer, viewport: { rotation } },
    ...{ width: WIDTH, height: HEIGHT },
  } as unknown as PageOverlayContext
}

const LINE: Rect = [0.1, 0.5, 0.8, 0.02]
const DOWN: Rect = [0.5, 0.1, 0.03, 0.8]

it.each<[number, Rect, object]>([
  [0, LINE, { left: 2, top: 296 }],
  [90, DOWN, { left: 196, top: 2 }],
  [180, LINE, { left: 378, top: 296 }],
  [270, DOWN, { left: 196, top: 578 }],
])('is where the line starts, page turned by %i°', (rotation, line, place) => {
  const mark = marginMark(page(rotation, [line]), line)
  expect(mark).toMatchObject({ ...place, width: 20, height: 20, narrow: false })
})

it.each([0.014, 0.03, 0.05, 0.06, 0.2])('covers no letters with a margin of %f', (margin) => {
  const line: Rect = [margin, 0.5, 0.7, 0.02]
  // The highlight begins later in the line, and the next line is close.
  const context = page(0, [line, [margin, 0.522, 0.7, 0.02]])
  const mark = marginMark(context, [0.4, 0.5, 0.2, 0.02])
  expect(mark.left + mark.width).toBeLessThanOrEqual(margin * WIDTH)
  expect(mark.narrow).toBe(margin < 0.055)
})

it('stays clear of a label in the margin', () => {
  const mark = marginMark(page(0, [LINE, [0.02, 0.2, 0.03, 0.6]]), LINE)
  expect(mark.left + mark.width).toBeLessThanOrEqual(0.02 * WIDTH)
})

const words = Array.from({ length: 8 }, (_, i): Rect => [0.1 + i / 10, 0.5, 0.08, 0.02])
const WORD: Rect = [0.42, 0.5, 0.05, 0.02]
it.each<[string, Piece, number]>([
  ['a slanted watermark', { rect: [0.05, 0.05, 0.9, 0.9], rotate: -52 }, 0],
  ['a large upright one', { rect: [0.35, 0.05, 0.2, 0.9], rotate: -90 }, 0],
  ['a large level one', [0.05, 0.4, 0.9, 0.2], 0],
])('the text counts, not %s over it', (_, watermark, turn) => {
  for (const text of [[LINE], words])
    for (const pieces of [[watermark, ...text], [...text, watermark]])
      for (const rect of [LINE, WORD]) expect(turnAt(page(0, pieces), rect)).toBe(turn)
})

it('reads upright text under a large level watermark', () => {
  const pieces: Piece[] = [[0.05, 0.4, 0.9, 0.2], { rect: DOWN, rotate: 90 }]
  expect(turnAt(page(0, pieces), DOWN)).toBe(1)
  expect(turnAt(page(0, pieces), [0.5, 0.45, 0.03, 0.05])).toBe(1)
})

it('takes slightly skewed text for what it is', () => {
  expect(turnAt(page(0, [{ rect: DOWN, rotate: -87.5 }]), DOWN)).toBe(3)
  expect(turnAt(page(0, [{ rect: LINE, rotate: 2 }]), LINE)).toBe(0)
})
