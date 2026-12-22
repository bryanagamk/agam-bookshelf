import { swipeAction, type TouchPoint } from './input'

export interface GestureHandlers {
  onSwipe: (action: 'next-page' | 'previous-page') => void
  /** One quick tap (touch) or click (mouse) that neither selected text nor dismissed a selection. */
  onTap: (x: number, y: number) => void
  onDoubleTap: (x: number, y: number) => void
  /** `x`, `y`: where the fingers' midpoint is now. `ratio`: finger distance against the start. */
  onPinchStart: (x: number, y: number) => void
  onPinch: (x: number, y: number, ratio: number) => void
  onPinchEnd: () => void
  /** Ctrl + wheel, which is also what a trackpad pinch sends. */
  onWheelZoom: (x: number, y: number, ratio: number) => void
  /** The page can be panned sideways, so a horizontal flick is not a page turn. */
  canPanSideways: () => boolean
}

const TAP_MAX_DISTANCE = 10
const TAP_MAX_DURATION = 300
/**
 * From lifting the finger to the next touch. Also how long a single tap waits, to be sure that no
 * second one follows.
 */
const DOUBLE_TAP_DELAY = 300
const DOUBLE_TAP_DISTANCE = 40
/** Things on a page that handle their own taps, such as links and controls. */
const INTERACTIVE = 'a, button, input, textarea, select, [role="button"]'

const hasSelection = () => document.getSelection()?.isCollapsed === false

/**
 * Touch gestures of the page area. Coordinates are relative to `element`. One-finger scrolling and
 * long-press text selection stay native; two fingers belong to the reader, because the browser's
 * own pinch would also enlarge the controls and blur the page.
 */
export function trackGestures(element: HTMLElement, handlers: GestureHandlers): () => void {
  const controller = new AbortController()
  const { signal } = controller
  /** `second`: may complete a double tap; the first tap then waits for how this touch ends. */
  let start: (TouchPoint & { selecting: boolean; nearEdge: boolean; second: boolean }) | null = null
  let pinchDistance = 0
  /** A tap that has not been reported yet. */
  let lastTap: TouchPoint | null = null
  let tapTimer: ReturnType<typeof setTimeout> | undefined
  let lastTouch = -Infinity

  const local = (x: number, y: number): [number, number] => {
    const box = element.getBoundingClientRect()
    return [x - box.left, y - box.top]
  }
  const midpoint = (touches: TouchList) =>
    local(
      (touches[0].clientX + touches[1].clientX) / 2,
      (touches[0].clientY + touches[1].clientY) / 2,
    )
  const spread = (touches: TouchList) =>
    Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY) ||
    1
  const endPinch = () => {
    if (pinchDistance === 0) return
    pinchDistance = 0
    handlers.onPinchEnd()
  }

  /** No second tap: reports the first one. */
  const settleTap = () => {
    clearTimeout(tapTimer)
    const tap = lastTap
    lastTap = null
    if (start) start.second = false
    if (tap && !hasSelection()) handlers.onTap(...local(tap.x, tap.y))
  }

  const onTouchStart = (event: TouchEvent) => {
    lastTouch = event.timeStamp
    if (event.touches.length === 2) {
      start = null
      lastTap = null
      clearTimeout(tapTimer)
      if (event.cancelable) event.preventDefault()
      pinchDistance = spread(event.touches)
      handlers.onPinchStart(...midpoint(event.touches))
      return
    }
    if (event.touches.length > 2) return endPinch()
    const { clientX: x, clientY: y } = event.touches[0]
    const second =
      lastTap !== null &&
      event.timeStamp - lastTap.time <= DOUBLE_TAP_DELAY &&
      Math.hypot(x - lastTap.x, y - lastTap.y) <= DOUBLE_TAP_DISTANCE
    if (second) {
      // Decided when this touch ends, or once it has lasted too long to be a tap.
      clearTimeout(tapTimer)
      tapTimer = setTimeout(settleTap, TAP_MAX_DURATION + 50)
    }
    start = {
      second,
      x,
      y,
      time: event.timeStamp,
      selecting: hasSelection(),
      // The screen edges belong to the browser's own back/forward gesture.
      nearEdge: x < 24 || x > window.innerWidth - 24,
    }
  }

  const onTouchMove = (event: TouchEvent) => {
    if (start?.second) {
      const { clientX: x, clientY: y } = event.touches[0]
      if (Math.hypot(x - start.x, y - start.y) > TAP_MAX_DISTANCE) settleTap()
    }
    if (pinchDistance === 0 || event.touches.length !== 2) return
    if (event.cancelable) event.preventDefault()
    handlers.onPinch(...midpoint(event.touches), spread(event.touches) / pinchDistance)
  }

  const onTouchEnd = (event: TouchEvent) => {
    lastTouch = event.timeStamp
    endPinch()
    const from = start
    start = null
    if (!from || event.touches.length > 0) return
    const touch = event.changedTouches[0]
    const end = { x: touch.clientX, y: touch.clientY, time: event.timeStamp }
    const isTap =
      Math.hypot(end.x - from.x, end.y - from.y) <= TAP_MAX_DISTANCE &&
      end.time - from.time <= TAP_MAX_DURATION
    if (isTap) return onTouchTap(event, end, from)
    if (from.second) settleTap()
    if (from.nearEdge || hasSelection() || handlers.canPanSideways()) return
    const action = swipeAction(from, end)
    if (action === 'next-page' || action === 'previous-page') handlers.onSwipe(action)
  }

  const onTouchTap = (
    event: TouchEvent,
    tap: TouchPoint,
    from: { selecting: boolean; second: boolean },
  ) => {
    if ((event.target as Element).closest(INTERACTIVE)) {
      if (from.second) settleTap()
      return
    }
    clearTimeout(tapTimer)
    if (from.second) {
      lastTap = null
      if (event.cancelable) event.preventDefault() // no word selection on top of the zoom
      return handlers.onDoubleTap(...local(tap.x, tap.y))
    }
    if (from.selecting) return // this tap only dismissed the selection
    lastTap = tap
    tapTimer = setTimeout(settleTap, DOUBLE_TAP_DELAY)
  }

  let pressedWithSelection = false
  const onMouseDown = () => {
    pressedWithSelection = hasSelection()
  }
  const onClick = (event: MouseEvent) => {
    // Browsers send a click after a touch as well; that one is handled above.
    if (event.timeStamp - lastTouch < 800 || event.detail > 1) return
    if (pressedWithSelection || hasSelection()) return
    if ((event.target as Element).closest(INTERACTIVE)) return
    handlers.onTap(...local(event.clientX, event.clientY))
  }

  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey) return
    event.preventDefault()
    // A mouse wheel notch is about 100, a trackpad pinch sends many small steps.
    const step = Math.max(-50, Math.min(50, event.deltaY))
    handlers.onWheelZoom(...local(event.clientX, event.clientY), Math.exp(-step / 200))
  }

  const active = { signal, passive: false }
  element.addEventListener('touchstart', onTouchStart, active)
  element.addEventListener('touchmove', onTouchMove, active)
  element.addEventListener('touchend', onTouchEnd, active)
  element.addEventListener(
    'touchcancel',
    () => {
      const second = start?.second
      start = null
      if (second) settleTap()
      endPinch()
    },
    { signal },
  )
  element.addEventListener('mousedown', onMouseDown, { signal })
  element.addEventListener('click', onClick, { signal })
  element.addEventListener('wheel', onWheel, active)
  // Safari zooms the whole page through its own gesture events unless they are cancelled.
  element.addEventListener('gesturestart', (event) => event.preventDefault(), active)
  return () => {
    clearTimeout(tapTimer)
    controller.abort()
  }
}
