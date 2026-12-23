import { MAX_SELECTED_PAGES, TEXT_LAYER_CLASS } from '@/features/reader/textSelection'
import { measureRects } from './measure'
import { charRangeOf, quoteOf, readPageText, snapToWords, wordsOf } from './pageText'
import type { Rect } from './rects'

/** Limits of the API contract (`Quote`, `Rects`). */
export const MAX_QUOTE_LENGTH = 10_000
export const MAX_RECTS = 200

/** What a selection becomes on one page: a highlight without colour. */
export interface HighlightDraft {
  /** 1-based. */
  page: number
  quote: string
  rects: Rect[]
}

export type SelectionResult =
  | { status: 'ready'; drafts: HighlightDraft[] }
  /** `loading`: a page in between has no text layer yet; reading again later may succeed. */
  | { status: 'too-many-pages' | 'too-long' | 'loading' }

const layerIn = (page: Element) => page.querySelector<HTMLElement>(`.${TEXT_LAYER_CLASS}`)

/**
 * Turns a selection into one draft per page. A highlight belongs to a single page, so a selection
 * across pages gives several. Null when no text of the reader inside `root` is selected.
 *
 * All or nothing: when a page in between cannot be read, no part of the selection is returned.
 */
export function readSelection(range: Range, root: ParentNode): SelectionResult | null {
  if (range.collapsed || !range.startContainer.isConnected) return null
  const touched = [...root.querySelectorAll<HTMLElement>('[data-page-number]')].filter((page) => {
    const layer = layerIn(page)
    return layer !== null && range.intersectsNode(layer)
  })
  if (touched.length === 0) return null

  const numbers = touched.map((page) => Number(page.dataset.pageNumber))
  const content = touched[0].parentElement
  // "Select all" starts before and ends after pages that are not in the DOM.
  const first = content && range.comparePoint(content, 0) === 0 ? 1 : Math.min(...numbers)
  const last =
    content && range.comparePoint(content, content.childNodes.length) === 0
      ? Number(content.dataset.pageCount ?? Math.max(...numbers))
      : Math.max(...numbers)
  if (last - first + 1 > MAX_SELECTED_PAGES) return { status: 'too-many-pages' }

  const drafts: HighlightDraft[] = []
  let complete = touched.length === last - first + 1
  for (const element of touched) {
    const layer = layerIn(element)
    const { textLayerStatus } = element.dataset
    if (!layer || (textLayerStatus !== 'ready' && textLayerStatus !== 'empty')) {
      complete = false
      continue
    }
    const text = readPageText(Number(element.dataset.pageNumber), layer)
    const selected = charRangeOf(text, range)
    if (!selected) continue
    const snapped = snapToWords(selected, wordsOf(text.text))
    const quote = quoteOf(text, snapped)
    const rects = measureRects(text, snapped)
    if (!quote || rects.length === 0) continue
    // The contract counts characters, not UTF-16 units.
    if ([...quote].length > MAX_QUOTE_LENGTH || rects.length > MAX_RECTS) {
      return { status: 'too-long' }
    }
    drafts.push({ page: text.page, quote, rects })
  }
  if (!complete) return { status: 'loading' }
  return drafts.length > 0 ? { status: 'ready', drafts } : null
}
