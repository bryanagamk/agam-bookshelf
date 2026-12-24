import { NotebookPen } from 'lucide-react'
import type { PageOverlayContext } from '@/features/reader'
import { cn } from '@/lib/utils'
import type { HighlightColor } from './engine/color'
import type { Rect } from './engine/rects'
import { marginMark, turnAt, type MarginMark } from './text-geometry'

/** The part of the API's `Highlight` that drawing and finding one needs. */
export interface PageHighlight {
  id: string | number
  page: number
  color: HighlightColor
  quote: string
  rects: Rect[]
  note?: object | null
  /** Set for what somebody else made public. */
  owner?: { display_name: string }
}

interface HighlightLayerProps {
  context: PageOverlayContext
  /** Highlights of the whole book; those of other pages are skipped. */
  highlights: readonly PageHighlight[]
  /** The highlight whose menu is open. */
  activeId?: PageHighlight['id'] | null
  onOpen: (id: PageHighlight['id']) => void
}

/**
 * Draws the highlights of one page; for `renderPageOverlay`. Nothing here catches the pointer, so
 * the text underneath stays selectable: taps go through `onPageTap` and `highlightAt`. The buttons
 * are for the keyboard and screen readers.
 */
export function HighlightLayer({ context, highlights, activeId, onOpen }: HighlightLayerProps) {
  const dark = context.theme === 'dark'
  const onPage = highlights
    .filter((highlight) => highlight.page === context.pageNumber)
    .sort((a, b) => comparePosition(a.rects[0], b.rects[0])) // the order of the Tab key
  // On which side the line belongs is only known with the text.
  const isTurning = context.textLayerStatus === 'loading' && context.viewport.rotation % 360 !== 0
  const marks = onPage.map(({ id, color, quote, rects, note, owner }) => {
      const active = id === activeId
      const bounds = boundsOf(rects)
      const boxes = rects.map((rect) => boxStyle(rect, bounds))
      return (
        <button
          key={id}
          type="button"
          data-annotation={id}
          aria-label={`Highlight${owner ? ` dari ${owner.display_name}` : ''}${note ? ' dengan catatan' : ''}: ${shorten(quote)}`}
          aria-pressed={active}
          // As large as the highlight: the browser scrolls to this box when it gets the focus.
          className="group/mark pointer-events-none absolute outline-none"
          style={boxStyle(bounds)}
          onClick={() => onOpen(id)}
        >
          {/* Opacity on the group: rects that touch must not get darker where they meet. */}
          {(!owner || active) && (
          <span data-overlay-blend className={fillOpacity(dark, active)}>
            {boxes.map((box, index) => (
              <span
                key={index}
                className="absolute rounded-[3px]"
                style={{ ...box, backgroundColor: `var(--highlight-${color})` }}
              />
            ))}
          </span>
          )}
          {/* A line under the text: a filled box is what the user marked. Names would cover letters. */}
          {owner && !isTurning &&
            boxes.map((box, index) => (
              <span
                key={index}
                data-underline
                className={cn('absolute', UNDERLINES[turnAt(context, rects[index])])}
                style={{ ...box, borderColor: lineColor(color, dark) }}
              />
            ))}
          {/* Where there is room is only known with the text. */}
          {note && !owner && context.textLayerStatus !== 'loading' && (
            <NoteMark mark={marginMark(context, rects[0])} context={context} bounds={bounds} />
          )}
          {/* Around the text, never over it. */}
          {boxes.map((box, index) => (
            <span
              key={index}
              data-outline
              className={cn(
                'absolute rounded-[3px] group-focus-visible/mark:outline-2',
                dark && active && 'outline-2',
              )}
              style={{ ...box, outlineColor: dark ? `var(--highlight-${color})` : undefined }}
            />
          ))}
        </button>
      )
    })
  if (context.textLayerStatus !== 'empty') return marks
  // Highlights can still come from an import, made with a copy of the book that has text.
  return (
    <>
      <NoTextNotice />
      {marks}
    </>
  )
}

/** Below the letters, which stand on another side of the box where the text is turned. */
const UNDERLINES = ['border-b-2', 'border-l-2', 'border-t-2', 'border-r-2']

interface NoteMarkProps {
  mark: MarginMark
  context: PageOverlayContext
  bounds: Rect
}

/** In the margin next to the first line; only a stroke where the margin is too narrow for more. */
function NoteMark({ mark, context, bounds: [left, top] }: NoteMarkProps) {
  return (
    <span
      data-note-mark={mark.narrow ? 'narrow' : ''}
      className={cn(
        'absolute flex items-center justify-center rounded-full',
        mark.narrow ? 'bg-primary' : 'bg-popover text-primary shadow-sm',
      )}
      style={{
        left: mark.left - left * context.width,
        top: mark.top - top * context.height,
        width: mark.width,
        height: mark.height,
      }}
    >
      {!mark.narrow && <NotebookPen aria-hidden="true" className="size-3" />}
    </span>
  )
}

const comparePosition = (a: Rect, b: Rect) => a[1] - b[1] || a[0] - b[0]

function boundsOf(rects: readonly Rect[]): Rect {
  const left = Math.min(...rects.map(([x]) => x))
  const top = Math.min(...rects.map(([, y]) => y))
  const right = Math.max(...rects.map(([x, , w]) => x + w))
  const bottom = Math.max(...rects.map(([, y, , h]) => y + h))
  return [left, top, right - left, bottom - top]
}

/** The slots are light, to be read through; a thin line needs more contrast on light paper. */
const lineColor = (color: HighlightColor, dark: boolean) =>
  dark ? `var(--highlight-${color})` : `color-mix(in oklab, var(--highlight-${color}) 72%, black)`

const percent = (value: number) => `${+(value * 100).toFixed(4)}%`

/** Places a rect of the page inside `parent`, which is a rect of the page as well. */
function boxStyle([x, y, w, h]: Rect, [left, top, width, height]: Rect = [0, 0, 1, 1]) {
  return {
    left: percent((x - left) / width),
    top: percent((y - top) / height),
    width: percent(w / width),
    height: percent(h / height),
  }
}

/** Screen readers read a label to its end; a highlight may be pages long. */
const MAX_LABEL_LENGTH = 100
function shorten(quote: string): string {
  if (quote.length <= MAX_LABEL_LENGTH) return quote
  return `${quote.slice(0, MAX_LABEL_LENGTH).replace(/\s+\S*$/, '')}…`
}

/**
 * On light paper the slot is multiplied with the page, which leaves dark letters dark. On dark
 * paper the colour lies over light letters as a veil: more than this and they become hard to read
 * (4.5:1), so there an open highlight gets an outline instead of more colour.
 */
function fillOpacity(dark: boolean, active: boolean): string {
  if (dark) return 'opacity-30'
  return active ? 'opacity-85' : 'opacity-50'
}

/** Stays on every scanned page, so it is kept small enough for the top margin. */
function NoTextNotice() {
  return (
    <p className="absolute inset-x-0 top-0 mx-auto w-fit rounded-b-lg bg-popover/94 px-2.5 py-0.5 text-[0.6875rem] whitespace-nowrap text-popover-foreground shadow-sm">
      Tanpa teks, tidak bisa di-highlight
    </p>
  )
}
