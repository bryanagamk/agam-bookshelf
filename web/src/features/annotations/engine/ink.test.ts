import { describe, expect, it } from 'vitest'
import { inkProfile, splitWords } from './ink'

/** `#` is ink; every character is one pixel. */
function pixels(rows: string[], paper = 255, ink = 0) {
  const data = new Uint8ClampedArray(rows.join('').length * 4)
  ;[...rows.join('')].forEach((pixel, index) => {
    data.fill(pixel === '#' ? ink : paper, index * 4, index * 4 + 3)
    data[index * 4 + 3] = 255
  })
  return { data, width: rows[0].length, height: rows.length }
}
const profile = (text: string) => [...text].map((column) => column === '#')

describe('inkProfile', () => {
  it('finds the columns with ink, on light and on dark paper', () => {
    const rows = ['#..#.', '#....']
    expect(inkProfile(pixels(rows), false)).toEqual(profile('#..#.'))
    expect(inkProfile(pixels(rows, 20, 230), false)).toEqual(profile('#..#.'))
  })

  it('looks at rows for vertical text', () => {
    expect(inkProfile(pixels(['#..', '...', '..#']), true)).toEqual(profile('#.#'))
  })
})

describe('splitWords', () => {
  it('takes the widest blanks as spaces', () => {
    expect(splitWords(profile('..##.#...#.##...##.'), 3)).toEqual([
      [2, 6],
      [9, 13],
      [16, 18],
    ])
    expect(splitWords(profile('.##.#.'), 1)).toEqual([[1, 5]])
  })

  it('gives up without enough blanks or without ink', () => {
    expect(splitWords(profile('########'), 2)).toBeNull()
    expect(splitWords(profile('....'), 1)).toBeNull()
  })
})
