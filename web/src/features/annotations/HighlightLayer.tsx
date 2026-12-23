import { NotebookPen } from 'lucide-react'
import type { PageOverlayContext } from '@/features/reader'
import { cn } from '@/lib/utils'
import type { HighlightColor } from './engine/color'
import type { Rect } from './engine/rects'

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
  if (context.textLayerStatus === 'empty') return <NoTextNotice />
  const dark = context.theme === 'dark'
  const onPage = highlights
    .filter((highlight) => highlight.page === context.pageNumber)
    .sort((a, b) => comparePosition(a.rects[0], b.rects[0])) // the order of the Tab key
  const turnAt = onPage.some(({ owner }) => owner) ? textTurns(context) : () => 0
  return onPage.map(({ id, color, quote, rects, note, owner }) => {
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
          {owner &&
            boxes.map((box, index) => (
              <span
                key={index}
                data-underline
                className={cn('absolute', UNDERLINES[turnAt(rects[index])])}
                style={{ ...box, borderColor: lineColor(color, dark) }}
              />
            ))}
          {note && !owner && (
            <span
              className="absolute flex size-4.5 -translate-y-1/2 items-center justify-center rounded-full bg-popover text-primary shadow-sm dense:size-5"
              data-note-mark
              style={inMargin(rects[0], bounds)}
            >
              <NotebookPen aria-hidden="true" className="size-3" />
            </span>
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
}

/** Below the letters, which stand on another side of the box where the text is turned. */
const UNDERLINES = ['border-b-2', 'border-l-2', 'border-t-2', 'border-r-2']

/** For each rect the clockwise quarter turns of the text under it: labels may differ from the rest. */
function textTurns({ viewport, textLayer, textLayerStatus }: PageOverlayContext) {
  const turn = (angle: number) => ((Math.round(angle / 90) % 4) + 4) % 4
  const page = turn(viewport.rotation)
  // pdf.js writes no `--rotate` for level text, so most pages need no measuring.
  const mixed =
    textLayerStatus === 'ready' && textLayer?.querySelector('[style*="--rotate"]') != null
  if (!mixed) return () => page
  const box = textLayer.getBoundingClientRect()
  const pieces = [...textLayer.querySelectorAll<HTMLElement>('span:not(.markedContent)')].map(
    (piece) => {
      const { left, top, right, bottom } = piece.getBoundingClientRect()
      return {
        left: (left - box.left) / box.width,
        top: (top - box.top) / box.height,
        right: (right - box.left) / box.width,
        bottom: (bottom - box.top) / box.height,
        turn: turn(
          viewport.rotation + (parseFloat(piece.style.getPropertyValue('--rotate')) || 0),
        ),
      }
    },
  )
  return ([x, y, w, h]: Rect) => {
    let most = 0
    let found = page
    for (const piece of pieces) {
      const width = Math.min(x + w, piece.right) - Math.max(x, piece.left)
      const height = Math.min(y + h, piece.bottom) - Math.max(y, piece.top)
      if (width <= 0 || height <= 0 || width * height <= most) continue
      most = width * height
      found = piece.turn
    }
    return found
  }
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

/** In the margin next to the first line: anywhere else it would cover letters. */
function inMargin([, y, , h]: Rect, [left, top, width, height]: Rect) {
  return {
    left: `calc(${percent(-left / width)} + 0.125rem)`,
    top: percent((y + h / 2 - top) / height),
  }
}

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
