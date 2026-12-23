import type { PageOverlayContext } from '@/features/reader'
import type { HighlightColor } from './engine/color'
import type { Rect } from './engine/rects'

/** The part of the API's `Highlight` that drawing and finding one needs. */
export interface PageHighlight {
  id: string | number
  page: number
  color: HighlightColor
  quote: string
  rects: Rect[]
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
  return highlights
    .filter((highlight) => highlight.page === context.pageNumber)
    .map(({ id, color, quote, rects }) => (
      <button
        key={id}
        type="button"
        aria-label={`Highlight: ${quote}`}
        className="group/mark pointer-events-none static"
        onClick={() => onOpen(id)}
      >
        {/* Opacity on the group: rects that touch must not get darker where they meet. */}
        <span data-overlay-blend className={id === activeId ? 'opacity-85' : 'opacity-50'}>
          {rects.map(([x, y, w, h], index) => (
            <span
              key={index}
              className="absolute rounded-[3px] group-focus-visible/mark:outline-2"
              style={{
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                width: `${w * 100}%`,
                height: `${h * 100}%`,
                backgroundColor: `var(--highlight-${color})`,
              }}
            />
          ))}
        </span>
      </button>
    ))
}

/** Stays on every scanned page, so it is kept small enough for the top margin. */
function NoTextNotice() {
  return (
    <p className="absolute inset-x-0 top-0 mx-auto w-fit rounded-b-lg bg-popover/94 px-2.5 py-0.5 text-[0.6875rem] whitespace-nowrap text-popover-foreground shadow-sm">
      Tanpa teks, tidak bisa di-highlight
    </p>
  )
}
