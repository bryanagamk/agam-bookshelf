export const TEXT_LAYER_CLASS = 'agam-text-layer'
export const END_OF_CONTENT_CLASS = 'agam-end-of-content'
/** A selection across more pages than this does not keep the pages in between mounted. */
export const MAX_SELECTED_PAGES = 5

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
  holdDragAnchor(root, signal)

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

/**
 * Chromium loses the start of some mouse drags, also on plain text: it places the caret from the
 * exact pointer position but compares it with the position in whole pixels. When the edge of a
 * letter lies between the two, every move starts a new, empty selection where the pointer is.
 * Happens to a few percent of drags on screens with fractional positions. Puts the start back.
 */
function holdDragAnchor(root: HTMLElement, signal: AbortSignal) {
  let pressedOn: Element | null = null
  let anchor: { node: Node; offset: number } | null = null

  root.addEventListener(
    'mousedown',
    (event) => {
      anchor = null
      // Double and triple clicks select by word and line, where the start may move.
      const plain = event.button === 0 && event.detail <= 1 && !event.shiftKey
      const target = event.target as Element
      pressedOn = plain && target.closest(`.${TEXT_LAYER_CLASS} span`) ? target : null
    },
    { signal },
  )
  document.addEventListener(
    'mousemove',
    () => {
      if (!pressedOn || anchor) return
      // Still the caret of the press: the browser handles this move after its listeners.
      const selection = document.getSelection()
      const node = selection?.anchorNode
      if (selection?.isCollapsed && node && pressedOn.contains(node)) {
        anchor = { node, offset: selection.anchorOffset }
      } else {
        pressedOn = null
      }
    },
    { signal },
  )
  document.addEventListener(
    'selectionchange',
    () => {
      const selection = document.getSelection()
      const { anchorNode, anchorOffset, focusNode } = selection ?? {}
      if (!pressedOn || !anchor || !selection?.isCollapsed || !focusNode) return
      if (anchorNode === anchor.node && anchorOffset === anchor.offset) return
      if (!anchor.node.isConnected) return
      selection.setBaseAndExtent(anchor.node, anchor.offset, focusNode, selection.focusOffset)
    },
    { signal },
  )
  const release = () => {
    pressedOn = null
  }
  // The last selectionchange of a drag comes after the button was released.
  const releaseSoon = () => setTimeout(release)
  document.addEventListener('mouseup', releaseSoon, { signal })
  window.addEventListener('blur', release, { signal })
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
