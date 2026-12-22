export type ReaderAction =
  | 'next-page'
  | 'previous-page'
  | 'first-page'
  | 'last-page'
  | 'zoom-in'
  | 'zoom-out'
  | 'fit-width'
  | 'toggle-focus'

const TEXT_ENTRY = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'

/**
 * Maps a key press to a reader action. Returns null for anything the reader must leave alone:
 * typing, browser shortcuts, keys already handled by a widget, and keys pressed elsewhere on the
 * page. Up/Down/PageUp/PageDown/Space stay native scrolling.
 */
export function keyToAction(event: KeyboardEvent, root: Element): ReaderAction | null {
  if (event.defaultPrevented || event.isComposing) return null
  if (event.ctrlKey || event.metaKey || event.altKey) return null
  const target = event.target
  if (target instanceof Element) {
    if (target.closest(TEXT_ENTRY)) return null
    // Focus on the reader, or on something around it such as <main> or <body>.
    if (!root.contains(target) && !target.contains(root)) return null
  }
  if (event.key === '+' || event.key === '=') return 'zoom-in'
  if (event.shiftKey) return null // Shift+arrows extend the text selection
  switch (event.key) {
    case 'ArrowRight':
      return 'next-page'
    case 'ArrowLeft':
      return 'previous-page'
    case 'Home':
      return 'first-page'
    case 'End':
      return 'last-page'
    case '-':
      return 'zoom-out'
    case '0':
      return 'fit-width'
    case 'f':
      return 'toggle-focus'
    default:
      return null
  }
}

export interface TouchPoint {
  x: number
  y: number
  time: number
}

const SWIPE_MIN_DISTANCE = 60
const SWIPE_MAX_DURATION = 600

/** A quick, clearly horizontal flick. Slow drags are left to scrolling and text selection. */
export function swipeAction(start: TouchPoint, end: TouchPoint): ReaderAction | null {
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (end.time - start.time > SWIPE_MAX_DURATION) return null
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) < 2 * Math.abs(dy)) return null
  return dx < 0 ? 'next-page' : 'previous-page'
}
