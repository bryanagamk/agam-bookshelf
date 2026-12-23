import { expect, it } from 'vitest'
import { highlightAt } from './hitTest'
import type { Rect } from './rects'

const at = (x: number, y: number, page = 1) => ({ page, x, y, width: 400, height: 600 })
const mark = (id: string, ...rects: Rect[]) => ({ id, page: 1, rects })
const long = mark('long', [0.5, 0.1, 0.4, 0.02], [0.1, 0.13, 0.8, 0.02])
const inner = mark('inner', [0.2, 0.13, 0.1, 0.02])

it('finds a highlight by any of its lines, only on its own page', () => {
  expect(highlightAt([long], at(0.6, 0.11))?.id).toBe('long')
  expect(highlightAt([long], at(0.15, 0.14))?.id).toBe('long')
  expect(highlightAt([long], at(0.2, 0.105))).toBeNull()
  expect(highlightAt([long], at(0.6, 0.11, 2))).toBeNull()
})

it('prefers the smallest of overlapping highlights, in any order', () => {
  expect(highlightAt([long, inner], at(0.25, 0.14))?.id).toBe('inner')
  expect(highlightAt([inner, long], at(0.25, 0.14))?.id).toBe('inner')
})

it('reaches a few pixels past the edge, but an exact hit wins', () => {
  expect(highlightAt([long], at(0.3, 0.155))?.id).toBe('long') // 3 px below
  expect(highlightAt([long], at(0.3, 0.17))).toBeNull()
  const below = mark('below', [0.1, 0.152, 0.8, 0.02])
  expect(highlightAt([below, long], at(0.3, 0.149))?.id).toBe('long')
})
