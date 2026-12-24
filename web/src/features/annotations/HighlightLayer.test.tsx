import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { PageOverlayContext } from '@/features/reader'
import type { Rect } from './engine/rects'
import { HighlightLayer } from './HighlightLayer'

/** A piece of text as pdf.js leaves it: `--rotate` only if it is turned. Places are fractions. */
interface Piece {
  rect: Rect
  rotate?: number
}

const at = ([x, y, w, h]: Rect) => () => new DOMRect(x * 600, y * 800, w * 600, h * 800)

function sides(rotation: number, pieces: Piece[], rects: Rect[], textLayerStatus = 'ready') {
  const textLayer = document.createElement('div')
  textLayer.getBoundingClientRect = at([0, 0, 1, 1])
  for (const { rect, rotate } of pieces) {
    const span = document.createElement('span')
    span.textContent = 'teks'
    if (rotate !== undefined) span.style.setProperty('--rotate', `${rotate}deg`)
    span.getBoundingClientRect = at(rect)
    textLayer.append(span)
  }
  const context = { pageNumber: 1, textLayerStatus, textLayer, viewport: { rotation } }
  const { container } = render(
    <HighlightLayer
      context={context as unknown as PageOverlayContext}
      highlights={rects.map((rect, id) => ({
        ...{ id, page: 1, color: 'green', quote: 'teks', rects: [rect] },
        owner: { display_name: 'Budi' },
      }))}
      onOpen={() => {}}
    />,
  )
  return [...container.querySelectorAll('[data-underline]')].map(
    ({ className }) => /border-([blrt])-2/.exec(className)?.[1],
  )
}

const LINE: Rect = [0.2, 0.3, 0.5, 0.02]
const LABEL: Rect = [0.02, 0.2, 0.03, 0.4]

it.each([
  [0, undefined, 'b'],
  [90, undefined, 'l'],
  [180, undefined, 't'],
  [270, undefined, 'r'],
  [90, -90, 'b'], // turned so that it reads normally
])('underlines below the letters: page %i°, text %s°', (rotation, rotate, side) => {
  expect(sides(rotation, [{ rect: LINE, rotate }], [LINE])).toEqual([side])
})

it.each(['before', 'after'])('is not misled by an upright label %s the text', (order) => {
  const pieces: Piece[] = [{ rect: LINE }, { rect: [0.2, 0.4, 0.5, 0.02] }]
  const label = { rect: LABEL, rotate: -90 }
  const all = order === 'before' ? [label, ...pieces] : [...pieces, label]
  // The highlight of the label itself has its line next to it.
  expect(sides(0, all, [LINE, LABEL, [0.8, 0.8, 0.1, 0.02]]).toSorted()).toEqual(['b', 'b', 'r'])
  expect(sides(0, all, [LINE])).toEqual(['b'])
})

it('draws what was imported for a page without text, next to the notice', () => {
  expect(sides(0, [], [LINE, LABEL], 'empty')).toEqual(['b', 'b'])
  expect(document.body.textContent).toContain('Tanpa teks, tidak bisa di-highlight')
  expect(sides(90, [], [LINE], 'empty')).toEqual(['l'])
})

it('waits for the text of a turned page', () => {
  expect(sides(90, [], [LINE], 'loading')).toEqual([])
  expect(sides(90, [], [LINE], 'error')).toEqual(['l'])
  expect(sides(0, [], [LINE], 'loading')).toEqual(['b'])
})
