import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { readSelection, type HighlightDraft, type SelectionResult } from './selection'

/** Handles are dragged in many small steps; measuring waits for a pause. */
const SETTLE_DELAY = 150
/** iOS drops the selection when a button is touched; it is kept until the click has arrived. */
const KEEP_DELAY = 350

export interface TextSelection {
  /** What is selected now; null when nothing is. */
  selection: SelectionResult | null
  /** The drafts of the selection as it is at this moment, also right after a handle was moved. */
  take: () => HighlightDraft[]
  /** Drops the browser's selection as well. */
  clear: () => void
}

/**
 * Follows the browser's own text selection in the reader inside `root`. Only `selectionchange`
 * reports the handles on phones: dragging them sends no pointer or touch events.
 */
export function useTextSelection(root: RefObject<HTMLElement | null>): TextSelection {
  const [selection, setSelection] = useState<SelectionResult | null>(null)
  /** Same as `selection`, readable outside rendering. */
  const latest = useRef<SelectionResult | null>(null)
  /** Selected since the last reading; needed when a button is pressed before the next one. */
  const unread = useRef<Range | null>(null)

  const read = useCallback((): SelectionResult | null => {
    const native = document.getSelection()
    if (!root.current || !native || native.rangeCount === 0) return null
    return readSelection(native.getRangeAt(0), root.current)
  }, [root])
  const store = useCallback((next: SelectionResult | null) => {
    latest.current = next
    if (!next) unread.current = null
    setSelection(next)
  }, [])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let mouseDown = false
    const update = () => {
      clearTimeout(timer)
      if (mouseDown) return // the bar must not appear under a drag that is still going on
      const next = read()
      if (next) unread.current = null
      if (next || !latest.current) store(next)
      else timer = setTimeout(() => store(null), KEEP_DELAY)
      // Nothing reports that the text of a page in between has arrived.
      if (next?.status === 'loading') timer = setTimeout(update, KEEP_DELAY)
    }
    const onSelectionChange = () => {
      clearTimeout(timer)
      const native = document.getSelection()
      if (native && !native.isCollapsed) unread.current = native.getRangeAt(0).cloneRange()
      timer = setTimeout(update, SETTLE_DELAY)
    }
    const onPointerDown = (event: PointerEvent) => {
      mouseDown = event.pointerType === 'mouse' && event.button === 0
    }
    const onRelease = () => {
      if (!mouseDown) return
      mouseDown = false
      onSelectionChange()
    }
    document.addEventListener('selectionchange', onSelectionChange)
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('pointerup', onRelease)
    document.addEventListener('pointercancel', onRelease)
    window.addEventListener('blur', onRelease)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelectionChange)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointerup', onRelease)
      document.removeEventListener('pointercancel', onRelease)
      window.removeEventListener('blur', onRelease)
    }
  }, [read, store])

  const take = useCallback(() => {
    const moved = () =>
      unread.current && root.current ? readSelection(unread.current, root.current) : null
    const current = read() ?? moved() ?? latest.current
    return current?.status === 'ready' ? current.drafts : []
  }, [read, root])
  const clear = useCallback(() => {
    document.getSelection()?.removeAllRanges()
    store(null)
  }, [store])
  return { selection, take, clear }
}
