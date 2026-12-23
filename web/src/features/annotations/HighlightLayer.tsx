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
  return highlights
    .filter((highlight) => highlight.page === context.pageNumber)
    .map(({ id, color, quote, rects }) => {
      const active = id === activeId
      const boxes = rects.map(([x, y, w, h]) => ({
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        width: `${w * 100}%`,
        height: `${h * 100}%`,
      }))
      return (
        <button
          key={id}
          type="button"
          aria-label={`Highlight: ${quote}`}
          aria-pressed={active}
          className="group/mark pointer-events-none static"
          onClick={() => onOpen(id)}
        >
          {/* Opacity on the group: rects that touch must not get darker where they meet. */}
          <span data-overlay-blend className={fillOpacity(dark, active)}>
            {boxes.map((box, index) => (
              <span
                key={index}
                className="absolute rounded-[3px]"
                style={{ ...box, backgroundColor: `var(--highlight-${color})` }}
              />
            ))}
          </span>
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
