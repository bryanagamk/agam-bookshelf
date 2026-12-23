import { afterEach, describe, expect, it, vi } from 'vitest'
import { charRangeOf, quoteOf, readPageText, snapToWords, wordsOf } from './pageText'

/** A text layer as pdf.js builds it: one span per piece of text, `<br>` after each line. */
function page(...lines: string[][]) {
  const layer = document.createElement('div')
  layer.innerHTML = lines
    .map((pieces) => pieces.map((piece) => `<span>${piece}</span>`).join(''))
    .join('<br>')
  const node = (index: number) => layer.querySelectorAll('span')[index].firstChild!
  const select = (from: number, start: number, to: number, end: number) => {
    const range = document.createRange()
    range.setStart(node(from), start)
    range.setEnd(node(to), end)
    const text = readPageText(1, layer)
    const selected = charRangeOf(text, range)
    return selected && quoteOf(text, snapToWords(selected, wordsOf(text.text)))
  }
  return { select }
}

describe.each(['Intl.Segmenter', 'fallback'])('selecting words with %s', (kind) => {
  afterEach(() => vi.unstubAllGlobals())
  const setUp = (...lines: string[][]) => {
    if (kind === 'fallback') vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined })
    return page(...lines)
  }

  it('grows to whole words across lines and pieces', () => {
    const { select } = setUp(['Dari jendela itu'], ['bisa meli', 'hat laut, lalu pulang'])
    expect(select(0, 7, 1, 2)).toBe('jendela itu bisa')
    expect(select(1, 7, 2, 1)).toBe('melihat')
    expect(select(2, 5, 2, 7)).toBe('laut')
  })

  it('does not take a word that is only touched at its edge', () => {
    const { select } = setUp(['satu dua tiga'])
    expect(select(0, 4, 0, 9)).toBe('dua')
  })

  it('treats a word with hyphens as one', () => {
    const { select } = setUp(['para ibu-ibu - bapak'])
    expect(select(0, 6, 0, 7)).toBe('ibu-ibu')
    expect(select(0, 10, 0, 14)).toBe('ibu-ibu -')
  })

  it('keeps selected punctuation and ignores blank selections', () => {
    const { select } = setUp(['(satu), dua'])
    expect(select(0, 2, 0, 7)).toBe('satu),')
    expect(select(0, 7, 0, 8)).toBeNull()
  })
})

it('drops control characters and broken surrogates from the quote', () => {
  const text = { page: 1, layer: document.createElement('div'), runs: [], text: 'a\u0000b \n c\uD800 😀' }
  expect(quoteOf(text, { start: 0, end: text.text.length })).toBe('ab c 😀')
})
