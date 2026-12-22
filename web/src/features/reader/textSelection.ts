export const TEXT_LAYER_CLASS = 'agam-text-layer'
export const END_OF_CONTENT_CLASS = 'agam-end-of-content'

/**
 * Keeps native text selection stable on absolutely positioned text spans. Without it, dragging
 * through the empty space between lines makes browsers select everything up to the end of the page.
 * Adapted from pdf.js' TextLayerBuilder (Apache-2.0): an unselectable filler covers the empty space
 * while selecting and, where the browser needs it, is moved next to the moving end of the selection.
 *
 * `onPagesChange` reports the pages holding the two ends of the selection, so the virtualizer can
 * keep them mounted: removing those nodes would destroy the user's selection while scrolling.
 */
export function trackTextSelection(
  root: HTMLElement,
  onPagesChange: (pages: number[]) => void,
): () => void {
  const controller = new AbortController()
  const { signal } = controller
  let pointerDown = false
  let previous: Range | null = null

  const layers = () => root.querySelectorAll<HTMLElement>(`.${TEXT_LAYER_CLASS}`)
  const fillerOf = (layer: Element) => layer.querySelector<HTMLElement>(`.${END_OF_CONTENT_CLASS}`)
  const reset = (layer: HTMLElement) => {
    layer.classList.remove('selecting')
    const filler = fillerOf(layer)
    if (!filler) return
    if (layer.lastChild !== filler) layer.append(filler)
    filler.removeAttribute('style')
  }
  const resetAll = () => layers().forEach(reset)

  const pageOf = (node: Node | null): number | null => {
    const element = node instanceof Element ? node : node?.parentElement
    const page = element?.closest<HTMLElement>('[data-page-number]')
    return page && root.contains(page) ? Number(page.dataset.pageNumber) : null
  }

  const onSelectionChange = () => {
    const selection = document.getSelection()
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    if (!selection || !range || (range.collapsed && !pointerDown)) {
      previous = null
      resetAll()
      onPagesChange([])
      return
    }
    const pages = [pageOf(selection.anchorNode), pageOf(selection.focusNode)]
    onPagesChange([...new Set(pages.filter((page) => page !== null))])

    for (const layer of layers()) {
      if (range.intersectsNode(layer)) layer.classList.add('selecting')
      else reset(layer)
    }
    if (pointerDown && !handlesEmptySpaceNatively()) moveFiller(range)
  }

  const moveFiller = (range: Range) => {
    const startMoved =
      previous !== null &&
      (range.compareBoundaryPoints(Range.END_TO_END, previous) === 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, previous) === 0)
    previous = range.cloneRange()

    let node: Node | null = startMoved ? range.startContainer : range.endContainer
    if (node.nodeType === Node.TEXT_NODE) node = node.parentNode
    if (!startMoved && range.endOffset === 0) {
      // The end sits before the first character of a span: attach to the preceding span instead.
      do {
        while (node && !node.previousSibling) node = node.parentNode
        node = node?.previousSibling ?? null
      } while (node && !node.hasChildNodes())
    }
    const layer = node?.parentElement
    const filler = layer?.classList.contains(TEXT_LAYER_CLASS) ? fillerOf(layer) : null
    if (!node || !layer || !filler || node === filler) return
    filler.style.width = `${layer.offsetWidth}px`
    filler.style.height = `${layer.offsetHeight}px`
    filler.style.userSelect = 'text'
    layer.insertBefore(filler, startMoved ? node : node.nextSibling)
  }

  root.addEventListener(
    'pointerdown',
    () => {
      pointerDown = true
    },
    { signal },
  )
  root.addEventListener(
    'mousedown',
    (event) => {
      const target = event.target as Element
      target.closest(`.${TEXT_LAYER_CLASS}`)?.classList.add('selecting')
    },
    { signal },
  )
  const release = () => {
    pointerDown = false
    resetAll()
  }
  document.addEventListener('pointerup', release, { signal })
  document.addEventListener('pointercancel', release, { signal })
  window.addEventListener('blur', release, { signal })
  document.addEventListener('selectionchange', onSelectionChange, { signal })
  return () => controller.abort()
}

let nativeSupport: boolean | undefined

/** Firefox and Chromium >= 148 ignore unselectable areas while dragging (same check as pdf.js). */
function handlesEmptySpaceNatively(): boolean {
  if (nativeSupport === undefined) {
    const chromium = /\bChrom(?:e|ium)\/(\d+)\b/.exec(navigator.userAgent)?.[1]
    nativeSupport = CSS.supports('-moz-user-select', 'none') && !chromium
    if (chromium) nativeSupport = Number(chromium) >= 148
  }
  return nativeSupport
}
