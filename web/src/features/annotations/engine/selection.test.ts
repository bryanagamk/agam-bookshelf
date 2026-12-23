import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_QUOTE_LENGTH, readSelection } from './selection'

const LINE = 20
/** Every page is 200 × 100 px, one line per 20 px, every character 2 px wide. */
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 100))
  Range.prototype.getClientRects = function (this: Range) {
    const span = this.startContainer.parentElement!
    const line = [...span.parentElement!.querySelectorAll('span')].indexOf(span)
    const width = (this.endOffset - this.startOffset) * 2
    return [new DOMRect(this.startOffset * 2, line * LINE, width, 10)] as unknown as DOMRectList
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

interface FakePage {
  page: number
  lines?: string[]
  status?: string
}
function reader(pages: FakePage[], pageCount = 50) {
  document.body.innerHTML = `<div id="root"><p>judul</p><div data-page-count="${pageCount}">${pages
    .map(
      ({ page, lines = ['satu dua tiga'], status = 'ready' }) =>
        `<div data-page-number="${page}" data-text-layer-status="${status}"><div class="agam-text-layer">${lines
          .map((line) => `<span>${line}</span>`)
          .join('<br>')}</div></div>`,
    )
    .join('')}</div></div>`
  const root = document.getElementById('root')!
  const text = (page: number, line = 0) =>
    root.querySelectorAll(`[data-page-number="${page}"] span`)[line].firstChild!
  const read = (start: [Node, number], end: [Node, number]) => {
    const range = document.createRange()
    range.setStart(...start)
    range.setEnd(...end)
    return readSelection(range, root)
  }
  return { root, text, read }
}

describe('readSelection', () => {
  it('returns quote and normalised rects of whole words', () => {
    const { text, read } = reader([{ page: 3, lines: ['satu dua', 'tiga empat'] }])
    expect(read([text(3), 6], [text(3, 1), 2])).toEqual({
      status: 'ready',
      drafts: [
        {
          page: 3,
          quote: 'dua tiga',
          rects: [
            [0.05, 0, 0.03, 0.1],
            [0, 0.2, 0.04, 0.1],
          ],
        },
      ],
    })
  })

  it('gives one draft per page and skips scanned pages in between', () => {
    const { text, read } = reader([{ page: 3 }, { page: 4, lines: [], status: 'empty' }, { page: 5 }])
    const result = read([text(3), 5], [text(5), 4])
    expect(result?.status === 'ready' && result.drafts.map((d) => [d.page, d.quote])).toEqual([
      [3, 'dua tiga'],
      [5, 'satu'],
    ])
  })

  it('returns nothing while a page in between is missing or not ready', () => {
    const missing = reader([{ page: 3 }, { page: 5 }])
    expect(missing.read([missing.text(3), 0], [missing.text(5), 4])).toEqual({ status: 'loading' })
    const loading = reader([{ page: 3 }, { page: 4, lines: [], status: 'loading' }, { page: 5 }])
    expect(loading.read([loading.text(3), 0], [loading.text(5), 4])).toEqual({ status: 'loading' })
  })

  it('refuses more pages than stay mounted, also for "select all"', () => {
    const far = reader([{ page: 3 }, { page: 8 }])
    expect(far.read([far.text(3), 0], [far.text(8), 4])).toEqual({ status: 'too-many-pages' })
    const selectAll = (pageCount: number) => {
      const { root, read } = reader([{ page: 1 }, { page: 2 }], pageCount)
      return read([root, 0], [root, root.childNodes.length])
    }
    expect(selectAll(50)).toEqual({ status: 'too-many-pages' })
    expect(selectAll(2)).toMatchObject({ status: 'ready' })
  })

  it('refuses a quote or a number of lines above the limits of the API', () => {
    const words = 'kata '.repeat(MAX_QUOTE_LENGTH / 5 + 1)
    const quote = reader([{ page: 1, lines: [words] }])
    expect(quote.read([quote.text(1), 0], [quote.text(1), words.length])).toEqual({
      status: 'too-long',
    })
    const lines = reader([{ page: 1, lines: Array<string>(201).fill('kata') }])
    vi.mocked(Element.prototype.getBoundingClientRect).mockReturnValue(
      new DOMRect(0, 0, 200, 201 * LINE),
    )
    expect(lines.read([lines.text(1), 0], [lines.text(1, 200), 4])).toEqual({ status: 'too-long' })
  })

  it('ignores a selection outside the pages', () => {
    const { root, read } = reader([{ page: 1 }])
    const title = root.querySelector('p')!.firstChild!
    expect(read([title, 0], [title, 3])).toBeNull()
  })
})
