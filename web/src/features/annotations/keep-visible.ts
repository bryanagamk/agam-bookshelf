const GAP = 16
/** The controls of phones lie over the pages. */
const TOOLBAR = 56

/** The card must not cover the highlight it is about. */
export function keepVisible(key: string): void {
  const mark = document.querySelector<HTMLElement>(`[data-annotation="${key}"] [data-outline]`)
  const scroller = mark?.closest('.agam-scroller')
  const card = document.querySelector('[data-reader-bar]')
  if (!mark || !scroller || !card) return
  // `scrollIntoView` would also move everything around the pages.
  const { top, bottom } = mark.getBoundingClientRect()
  const below = bottom - (card.getBoundingClientRect().top - GAP)
  const above = top - (scroller.getBoundingClientRect().top + TOOLBAR + GAP)
  const distance = above < 0 ? above : Math.min(Math.max(0, below), above)
  if (distance === 0) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  scroller.scrollBy({ top: distance, behavior: reduced ? 'auto' : 'smooth' })
}
