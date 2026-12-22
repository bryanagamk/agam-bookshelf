import { describe, expect, it } from 'vitest'
import type { OutlineNode } from './OutlinePanel'
import { chapterAt } from './useOutlinePages'

const node = (title: string) => ({ title, items: [] }) as unknown as OutlineNode

describe('chapterAt', () => {
  const [one, part, two] = [node('Bab 1'), node('1.1'), node('Bab 2')]
  const pages = new Map([
    [one, 3],
    [part, 3],
    [two, 9],
  ])
  it('finds the deepest entry that starts at or before the page', () => {
    expect(chapterAt(pages, 2)).toBeNull()
    expect(chapterAt(pages, 3)).toBe(part)
    expect(chapterAt(pages, 8)).toBe(part)
    expect(chapterAt(pages, 300)).toBe(two)
    expect(chapterAt(new Map(), 5)).toBeNull()
  })
})
