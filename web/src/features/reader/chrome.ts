/** When the floating controls of the phone layout show. Pure, so it can be tested without layout. */
export interface ChromeState {
  visible: boolean
  /** Distance scrolled in the current direction, px; positive is down. */
  travel: number
}

/** Small corrections of the thumb must not make the controls flicker. */
export const HIDE_AFTER = 24
export const SHOW_AFTER = 48

export const SHOWN: ChromeState = { visible: true, travel: 0 }
export const HIDDEN: ChromeState = { visible: false, travel: 0 }

/** Reading on hides the controls, scrolling back or reaching the top shows them. */
export function chromeAfterScroll(state: ChromeState, delta: number, atTop: boolean): ChromeState {
  if (atTop) return SHOWN
  const sameDirection = Math.sign(delta) === Math.sign(state.travel)
  const travel = sameDirection ? state.travel + delta : delta
  if (travel > HIDE_AFTER) return HIDDEN
  if (travel < -SHOW_AFTER) return SHOWN
  return { ...state, travel }
}
