import { useEffect } from 'react'

/**
 * The on-screen keyboard lies over the page: neither iOS nor Android moves what is fixed to the
 * bottom of the screen. While `active`, `--keyboard-inset` is how much of the bottom it covers and
 * `--visible-height` what is left above it.
 */
export function useKeyboardInset(active: boolean): void {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!active || !viewport) return
    const { style } = document.documentElement
    const update = () => {
      // Zooming in with two fingers makes the viewport smaller as well.
      if (viewport.scale > 1.05) return
      const covered = window.innerHeight - viewport.height - viewport.offsetTop
      style.setProperty('--keyboard-inset', `${Math.max(0, Math.round(covered))}px`)
      style.setProperty('--visible-height', `${Math.round(viewport.height)}px`)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      style.removeProperty('--keyboard-inset')
      style.removeProperty('--visible-height')
    }
  }, [active])
}
