import { act, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageOverlayContext } from '@/features/reader'
import { loadLastColor, saveLastColor, useTextSelection } from './engine'
import { HighlightLayer, type PageHighlight } from './HighlightLayer'
import { SelectionBar } from './SelectionBar'

const context = (pageNumber: number, textLayerStatus = 'ready') =>
  ({ pageNumber, textLayerStatus }) as PageOverlayContext

describe('HighlightLayer', () => {
  const highlights: PageHighlight[] = [
    { id: 1, page: 1, color: 'green', quote: 'satu', rects: [[0.1, 0.2, 0.3, 0.02]] },
    { id: 2, page: 2, color: 'red', quote: 'dua', rects: [[0, 0, 1, 1]] },
  ]

  it('draws its own page in %, without catching the pointer, and opens with the keyboard', () => {
    const onOpen = vi.fn()
    render(<HighlightLayer context={context(1)} highlights={highlights} onOpen={onOpen} />)
    const mark = screen.getByRole('button', { name: 'Highlight: satu' })
    expect(screen.getAllByRole('button')).toEqual([mark])
    expect(mark.className).toContain('pointer-events-none')
    expect(mark.style.left).toBe('10%')
    expect(mark.style.width).toBe('30%')
    fireEvent.click(mark)
    expect(onOpen).toHaveBeenCalledWith(1)
  })

  it('gives the button the box around all lines, with the lines inside it', () => {
    const rects: PageHighlight['rects'] = [
      [0.5, 0.2, 0.4, 0.02],
      [0.1, 0.22, 0.4, 0.02],
    ]
    render(
      <HighlightLayer
        context={context(1)}
        highlights={[{ id: 1, page: 1, color: 'green', quote: 'satu', rects }]}
        onOpen={() => {}}
      />,
    )
    const mark = screen.getByRole('button')
    const box = ({ style }: HTMLElement) => [style.left, style.top, style.width, style.height]
    expect(box(mark)).toEqual(['10%', '20%', '80%', '4%'])
    expect([...mark.querySelectorAll<HTMLElement>('[data-outline]')].map(box)).toEqual([
      ['50%', '0%', '50%', '50%'],
      ['0%', '50%', '50%', '50%'],
    ])
  })

  it('goes through the page from top to bottom and shortens long labels', () => {
    const at = (id: number, x: number, y: number, quote: string): PageHighlight => ({
      ...{ id, page: 1, color: 'green', quote },
      rects: [[x, y, 0.1, 0.02]],
    })
    const marks = [
      at(1, 0.1, 0.8, 'bawah'),
      at(2, 0.5, 0.1, 'kanan'),
      at(3, 0.1, 0.1, 'kata '.repeat(100).trim()),
    ]
    render(<HighlightLayer context={context(1)} highlights={marks} onOpen={() => {}} />)
    const labels = screen.getAllByRole('button').map((mark) => mark.getAttribute('aria-label')!)
    expect(labels.slice(1)).toEqual(['Highlight: kanan', 'Highlight: bawah'])
    expect(labels[0]).toMatch(/^Highlight: (kata )+kata…$/)
    expect(labels[0].length).toBeLessThan(120)
  })

  it('marks the open highlight with an outline on dark paper, not with more colour', () => {
    const layer = (theme: string, activeId: number | null) => {
      const view = render(
        <HighlightLayer
          context={{ ...context(1), theme } as PageOverlayContext}
          highlights={highlights}
          activeId={activeId}
          onOpen={() => {}}
        />,
      )
      const fill = view.container.querySelector('[data-overlay-blend]')!.className
      const outline = view.container.querySelector('[data-outline]')!.classList
      view.unmount()
      return [fill, outline.contains('outline-2')]
    }
    expect(layer('dark', null)).toEqual(['opacity-30', false])
    expect(layer('dark', 1)).toEqual(['opacity-30', true])
    expect(layer('light', null)).toEqual(['opacity-50', false])
    expect(layer('light', 1)).toEqual(['opacity-85', false])
  })

  it('says that a page without text cannot be highlighted', () => {
    render(<HighlightLayer context={context(1, 'empty')} highlights={[]} onOpen={() => {}} />)
    expect(screen.getByText(/tidak bisa di-highlight/)).toBeTruthy()
  })
})

describe('last colour', () => {
  afterEach(() => localStorage.clear())
  it('is remembered; yellow the first time and for unknown values', () => {
    expect(loadLastColor()).toBe('yellow')
    saveLastColor('blue')
    expect(loadLastColor()).toBe('blue')
    localStorage.setItem('agam.reader.highlight-color', 'pink')
    expect(loadLastColor()).toBe('yellow')
  })
})

describe('useTextSelection', () => {
  const taken = vi.fn()
  function Reader() {
    const root = useRef<HTMLDivElement>(null)
    const { selection, take, clear } = useTextSelection(root)
    return (
      <div ref={root}>
        <div>
          <div data-page-number="1" data-text-layer-status="ready">
            <div className="agam-text-layer">
              <span>satu dua tiga</span>
            </div>
          </div>
        </div>
        {selection && (
          <SelectionBar
            selection={selection}
            color="yellow"
            onHighlight={() => {
              taken(take().map((draft) => draft.quote))
              clear()
            }}
          />
        )}
      </div>
    )
  }
  const select = (start: number, end: number) => {
    const text = screen.getByText('satu dua tiga').firstChild!
    document.getSelection()!.setBaseAndExtent(text, start, text, end)
    document.dispatchEvent(new Event('selectionchange'))
  }
  const drop = () => {
    document.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
  const button = () => screen.queryByRole('button', { name: 'Tandai' })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 99))
    Range.prototype.getClientRects = () => [new DOMRect(10, 10, 50, 10)] as unknown as DOMRectList
    render(<Reader />)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    taken.mockClear()
    document.getSelection()!.removeAllRanges()
  })

  it('works several times in a row', () => {
    for (const [start, end, quote] of [
      [0, 2, 'satu'],
      [6, 10, 'dua tiga'],
    ] as const) {
      select(start, end)
      wait(200)
      fireEvent.click(button()!)
      expect(taken).toHaveBeenLastCalledWith([quote])
      expect(button()).toBeNull()
      expect(document.getSelection()!.isCollapsed).toBe(true)
    }
  })

  it('survives a browser that drops the selection when the button is touched', () => {
    select(0, 2)
    wait(200)
    select(0, 7) // the handle moved, and the button is pressed right after
    drop()
    fireEvent.click(button()!)
    expect(taken).toHaveBeenCalledWith(['satu dua'])
  })

  it('closes when the selection is gone, and waits while the mouse is dragging', () => {
    select(0, 2)
    wait(200)
    drop()
    wait(600)
    expect(button()).toBeNull()

    const down = new MouseEvent('pointerdown', { button: 0 })
    Object.defineProperty(down, 'pointerType', { value: 'mouse' })
    fireEvent(document, down)
    select(0, 2)
    wait(1000)
    expect(button()).toBeNull()
    fireEvent(document, new MouseEvent('pointerup'))
    wait(200)
    expect(button()).not.toBeNull()
  })
})
