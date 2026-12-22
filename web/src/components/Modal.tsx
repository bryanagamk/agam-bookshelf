import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './Button'
import { focusableIn, pushModal, restoreFocus } from './modal-stack'

export interface ModalProps {
  open: boolean
  onClose: () => void
  title: string
  description?: ReactNode
  children?: ReactNode
  /** Baris tombol di bawah. */
  footer?: ReactNode
  /** `false` selama proses berjalan: Escape, klik latar, dan tombol tutup tidak berlaku. */
  dismissible?: boolean
  size?: 'sm' | 'md' | 'lg'
  role?: 'dialog' | 'alertdialog'
}

const WIDTHS = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl' }

/**
 * Dialog modal: fokus terperangkap di dalam dan kembali ke pemicu saat ditutup. Fokus awal jatuh
 * ke elemen ber-`data-autofocus`, lalu elemen interaktif pertama di isi/footer.
 */
export function Modal({ open, ...props }: ModalProps) {
  return open ? createPortal(<ModalLayer {...props} />, document.body) : null
}

function ModalLayer({
  onClose,
  title,
  description,
  children,
  footer,
  dismissible = true,
  size = 'md',
  role = 'dialog',
}: Omit<ModalProps, 'open'>) {
  const layerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const pressedBackdrop = useRef(false)
  // Dibaca saat render pertama: setelah commit, `autoFocus` di dalam dialog sudah memindah fokus.
  const [opener] = useState(() => document.activeElement)
  const titleId = useId()
  const descriptionId = useId()

  useLayoutEffect(() => {
    const panel = panelRef.current!
    const pop = pushModal(layerRef.current!)
    if (!panel.contains(document.activeElement)) {
      const target =
        panel.querySelector<HTMLElement>('[data-autofocus]') ??
        focusableIn(bodyRef.current!)[0] ??
        panel
      target.focus()
    }
    return () => {
      pop()
      restoreFocus(opener)
    }
  }, [opener])

  function onKeyDown(event: KeyboardEvent) {
    // Event React menembus portal: jangan sampai modal induk ikut menangani.
    event.stopPropagation()
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      if (dismissible) onClose()
      return
    }
    if (event.key !== 'Tab') return
    const items = focusableIn(panelRef.current!)
    const first = items[0]
    const last = items.at(-1)
    const active = document.activeElement
    if (!first || !last) {
      event.preventDefault()
    } else if (event.shiftKey && (active === first || active === panelRef.current)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      ref={layerRef}
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/50 p-4"
      onKeyDown={onKeyDown}
      // Tutup hanya bila klik dimulai DAN berakhir di latar (bukan saat menyeleksi teks keluar).
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        event.stopPropagation()
        if (dismissible && pressedBackdrop.current && event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={`flex max-h-full w-full flex-col rounded-xl border border-line bg-surface text-ink shadow-xl outline-none ${WIDTHS[size]}`}
      >
        <div className="flex items-start gap-2 pt-2 pr-2 pl-5">
          <h2 id={titleId} className="min-w-0 flex-1 pt-2.5 text-lg font-semibold break-words">
            {title}
          </h2>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Tutup"
            disabled={!dismissible}
            onClick={onClose}
          >
            <X aria-hidden className="size-5" />
          </Button>
        </div>
        <div ref={bodyRef} className="flex min-h-0 flex-col">
          <div className="min-h-0 space-y-4 overflow-y-auto px-5 pt-1 pb-5">
            {description && (
              <div id={descriptionId} className="text-sm text-muted">
                {description}
              </div>
            )}
            {children}
          </div>
          {footer && (
            <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
