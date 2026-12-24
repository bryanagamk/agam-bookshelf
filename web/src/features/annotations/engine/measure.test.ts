import { afterEach, expect, it, vi } from 'vitest'
import { measureRects } from './measure'

/** Ink `[from, to)` along the line and across it, from the tops of the letters down. */
type Ink = [from: number, to: number, top: number, bottom: number]

const PAGE = 100
const LINE = 80
const HEIGHT = 20
const CHAR = 10
/** The text layer has its words at 0–20, 30–50 and 60–80. */
const TEXT = 'ab cd ef'

/** Turns a box of the line, which starts in the corner of the page, clockwise with its page. */
function turned([from, to, top, bottom]: Ink, angle: number): DOMRect {
  if (angle === 90) return new DOMRect(HEIGHT - bottom, from, bottom - top, to - from)
  if (angle === 180) return new DOMRect(LINE - to, HEIGHT - bottom, to - from, bottom - top)
  if (angle === 270) return new DOMRect(top, LINE - to, bottom - top, to - from)
  return new DOMRect(from, top, to - from, bottom - top)
}

/** Where along the line, in px, the rect of "cd" begins and ends. */
function placeOfSecondWord(ink: Ink[], angle = 0): number[] {
  const layer = document.createElement('div')
  layer.dataset.mainRotation = String(angle)
  layer.getBoundingClientRect = () => new DOMRect(0, 0, PAGE, PAGE)
  const span = document.createElement('span')
  span.textContent = TEXT
  layer.append(span)
  Range.prototype.getClientRects = function () {
    const box: Ink = [this.startOffset * CHAR, this.endOffset * CHAR, 0, HEIGHT]
    return [turned(box, angle)] as unknown as DOMRectList
  }

  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = PAGE
  const boxes = ink.map((box) => turned(box, angle))
  const getImageData = (left: number, top: number, width: number, height: number) => {
    const data = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let i = 0; i < width * height; i++) {
      const [x, y] = [left + (i % width), top + Math.floor(i / width)]
      if (boxes.some((b) => x >= b.left && x < b.right && y >= b.top && y < b.bottom))
        data.fill(0, i * 4, i * 4 + 3)
    }
    return { data, width, height }
  }
  vi.spyOn(canvas, 'getContext').mockReturnValue({ getImageData } as never)
  document.createElement('div').append(canvas, layer)

  const runs = [{ node: span.firstChild as Text, start: 0 }]
  const [[x, y, w, h]] = measureRects({ page: 1, layer, text: TEXT, runs }, { start: 3, end: 5 })
  const [start, end] = angle % 180 ? [y, y + h] : [x, x + w]
  const along = angle >= 180 ? [LINE - end * PAGE, LINE - start * PAGE] : [start * PAGE, end * PAGE]
  return along.map((value) => +value.toFixed(2))
}
const original = Range.prototype.getClientRects
afterEach(() => {
  Range.prototype.getClientRects = original
})

const WORDS: Ink[] = [
  [0, 20, 6, 16],
  [34, 54, 6, 16],
  [64, 80, 6, 16],
]
const PAINTED = [33.4, 54.6] // with a little room around the ink
const TEXT_LAYER = [30, 50]

it.each([0, 90, 180, 270])('takes the painted place of a word at %i degrees', (angle) => {
  // A tail of the line above, in the space before the word. Upside down it would look like a comma.
  expect(placeOfSecondWord([...WORDS, [24, 31, 0, 4]], angle)).toEqual(PAINTED)
})

it.each([0, 90, 180, 270])('is not misled by a tail that touches a letter, at %i degrees', (angle) => {
  const tight: Ink[] = [...WORDS, [18, 36, 2, 7]]
  expect(placeOfSecondWord(tight, angle)).toEqual(PAINTED)
})

it('keeps the place of the text layer when the line cannot be told apart', () => {
  const underlined: Ink[] = [...WORDS, [0, 80, 12, 13]]
  expect(placeOfSecondWord(underlined)).toEqual(TEXT_LAYER)
  // Two words of quite another width: a wide letter space was taken for the space between words.
  const spaced: Ink[] = [
    [0, 5, 6, 16],
    [15, 54, 6, 16],
    [64, 80, 6, 16],
  ]
  expect(placeOfSecondWord(spaced)).toEqual(TEXT_LAYER)
})

it('keeps the place of the text layer when nothing is painted yet', () => {
  expect(placeOfSecondWord([])).toEqual(TEXT_LAYER)
})
