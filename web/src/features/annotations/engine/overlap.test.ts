import { expect, it } from 'vitest'
import { overlaps } from './overlap'
import type { Rect } from './rects'

const at = (rect: Rect, page = 1) => ({ page, rects: [rect] })
const text = at([0.1, 0.2, 0.5, 0.02])

it.each([
  ['the same text', at([0.1, 0.2, 0.5, 0.02]), true],
  ['a part of it', at([0.3, 0.201, 0.1, 0.018]), true],
  ['the next line, whose box touches', at([0.1, 0.217, 0.5, 0.02]), false],
  ['the next word', at([0.599, 0.2, 0.1, 0.02]), false],
  ['another page', at([0.1, 0.2, 0.5, 0.02], 2), false],
])('compares with %s', (_, other, expected) => {
  expect(overlaps(text, other)).toBe(expected)
  expect(overlaps(other, text)).toBe(expected)
})
