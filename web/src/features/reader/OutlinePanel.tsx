import { useEffect, useRef } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { ReaderPanel } from './ReaderPanel'
import type { OutlinePages } from './useOutlinePages'

export type OutlineNode = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>[number]

interface OutlinePanelProps {
  open: boolean
  items: OutlineNode[]
  /** Known once the panel has been opened. */
  pages: OutlinePages
  /** The entry being read. */
  current: OutlineNode | null
  onSelect: (item: OutlineNode) => void
  onClose: () => void
  onFocusDocument: () => void
}

export function OutlinePanel(props: OutlinePanelProps) {
  const { open, items, pages, current, onSelect, onClose, onFocusDocument } = props
  const jumped = useRef(false)
  useEffect(() => {
    if (open) jumped.current = false
  }, [open])
  return (
    <ReaderPanel
      open={open}
      onClose={onClose}
      title="Daftar isi"
      side="left"
      returnToDocument={() => jumped.current}
      onFocusDocument={onFocusDocument}
    >
      <nav aria-label="Daftar isi" className="agam-outline">
        <OutlineList
          items={items}
          pages={pages}
          current={current}
          onSelect={(item) => {
            jumped.current = true
            onSelect(item)
          }}
        />
      </nav>
    </ReaderPanel>
  )
}

type OutlineListProps = Pick<OutlinePanelProps, 'items' | 'pages' | 'current' | 'onSelect'>

function OutlineList({ items, ...rest }: OutlineListProps) {
  return (
    <ul>
      {items.map((item, index) => (
        <li key={index}>
          <OutlineEntry item={item} {...rest} />
          {item.items.length > 0 && <OutlineList items={item.items} {...rest} />}
        </li>
      ))}
    </ul>
  )
}

function OutlineEntry({
  item,
  pages,
  current,
  onSelect,
}: Omit<OutlineListProps, 'items'> & { item: OutlineNode }) {
  const title = item.title.trim() || '(Tanpa judul)'
  const active = item === current
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) button.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  if (item.url) {
    return (
      <a href={item.url} target="_blank" rel="noopener noreferrer">
        {title}
      </a>
    )
  }
  const page = pages.get(item)
  return (
    <button
      ref={button}
      type="button"
      disabled={!item.dest}
      aria-label={page ? `${title}, halaman ${page}` : undefined}
      aria-current={active || undefined}
      onClick={() => onSelect(item)}
    >
      <span className="min-w-0 flex-1">{title}</span>
      {page && <span className="agam-outline-page">{page}</span>}
    </button>
  )
}
