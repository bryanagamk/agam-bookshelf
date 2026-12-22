import { describe, expect, it } from 'vitest'
import { chromeAfterScroll, HIDDEN, SHOWN, type ChromeState } from './chrome'

const scroll = (state: ChromeState, deltas: number[], atTop = false) =>
  deltas.reduce((current, delta) => chromeAfterScroll(current, delta, atTop), state)

describe('chromeAfterScroll', () => {
  it('hides while reading on and returns when scrolling back', () => {
    expect(scroll(SHOWN, [10, 10]).visible).toBe(true)
    expect(scroll(SHOWN, [10, 10, 10]).visible).toBe(false)
    expect(scroll(HIDDEN, [-20, -20]).visible).toBe(false)
    expect(scroll(HIDDEN, [-20, -20, -20]).visible).toBe(true)
  })

  it('ignores small movements to and fro', () => {
    expect(scroll(SHOWN, [20, -2, 20, -2, 20]).visible).toBe(true)
    expect(scroll(HIDDEN, [-40, 2, -40, 2]).visible).toBe(false)
  })

  it('always shows at the top of the book', () => {
    expect(scroll(HIDDEN, [-1], true).visible).toBe(true)
  })
})
