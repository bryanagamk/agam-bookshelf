import { X } from 'lucide-react'
import { useContext, useEffect, useEffectEvent, useRef, type ReactNode } from 'react'
import { BottomSheet } from '@/components/BottomSheet'
import { Button } from '@/components/ui/button'
import { OpenPanelsContext, useOnlyOnePanelFits, useIsCompactReader } from './reader-place'

interface ReaderPanelProps {
  open: boolean
  onClose: () => void
  title: string
  /** Where the panel is attached on wide screens. */
  side: 'left' | 'right'
  /** Focus goes to the document instead of back to the button, after the reader jumped. */
  returnToDocument?: () => boolean
  onFocusDocument?: () => void
  children: ReactNode
}

/** Next to the page on wide screens, a sheet that can be dragged over it on phones. */
export function ReaderPanel(props: ReaderPanelProps) {
  const compact = useIsCompactReader()
  if (!compact) return props.open ? <SidePanel {...props} /> : null
  return (
    <BottomSheet
      expandable
      overlay="clear"
      open={props.open}
      onClose={props.onClose}
      title={props.title}
      onCloseAutoFocus={(event) => {
        if (!props.returnToDocument?.()) return
        event.preventDefault()
        props.onFocusDocument?.()
      }}
    >
      {props.children}
    </BottomSheet>
  )
}

function SidePanel({ title, side, onClose, children }: ReaderPanelProps) {
  const closeButton = useRef<HTMLButtonElement>(null)
  const openPanels = useContext(OpenPanelsContext)
  const onlyOne = useOnlyOnePanelFits()
  const closeSelf = useEffectEvent(onClose)
  useEffect(() => {
    const close = () => closeSelf()
    // Also when the screen becomes narrow, such as a tablet that is turned.
    if (onlyOne) openPanels.forEach((closeOther) => closeOther())
    openPanels.add(close)
    return () => void openPanels.delete(close)
  }, [onlyOne, openPanels])
  useEffect(() => {
    const opener = document.activeElement
    closeButton.current?.focus({ preventScroll: true })
    return () => {
      // Only when focus would be lost with the panel, not when the user already moved on.
      if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus()
    }
  }, [])
  return (
    <section
      aria-label={title}
      data-side={side}
      className="agam-panel"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        onClose()
      }}
    >
      <div className="flex items-center justify-between py-2 pr-2 pl-5">
        <h2 className="font-semibold">{title}</h2>
        <Button
          ref={closeButton}
          variant="ghost"
          size="icon-sm"
          aria-label={`Tutup ${title.toLowerCase()}`}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {children}
    </section>
  )
}
