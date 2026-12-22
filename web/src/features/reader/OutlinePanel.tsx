import { X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

export type OutlineNode = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number]

interface OutlinePanelProps {
  items: OutlineNode[]
  onSelect: (item: OutlineNode) => void
  onClose: () => void
}

export function OutlinePanel({ items, onSelect, onClose }: OutlinePanelProps) {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => closeButton.current?.focus({ preventScroll: true }), [])
  return (
    <nav
      className="agam-outline"
      aria-label="Daftar isi"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        onClose()
      }}
    >
      <div className="agam-outline-header">
        <h2>Daftar isi</h2>
        <button
          ref={closeButton}
          type="button"
          className="agam-button"
          aria-label="Tutup daftar isi"
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <OutlineList items={items} onSelect={onSelect} />
    </nav>
  )
}

function OutlineList({ items, onSelect }: Pick<OutlinePanelProps, 'items' | 'onSelect'>) {
  return (
    <ul>
      {items.map((item, index) => {
        const title = item.title.trim() || '(Tanpa judul)'
        return (
          <li key={index}>
            {item.url ? (
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {title}
              </a>
            ) : (
              <button type="button" disabled={!item.dest} onClick={() => onSelect(item)}>
                {title}
              </button>
            )}
            {item.items.length > 0 && <OutlineList items={item.items} onSelect={onSelect} />}
          </li>
        )
      })}
    </ul>
  )
}
