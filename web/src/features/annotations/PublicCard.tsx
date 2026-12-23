import { Copy, Trash2 } from 'lucide-react'
import { useEffect } from 'react'
import { CardHeader, NoteText, type CardPosition } from './AnnotationCard'
import type { PublicHighlightItem, PublicNoteItem } from './data/types'
import { keepVisible } from './keep-visible'
import { BarButton, ReaderBar } from './ReaderBar'

interface PublicCardProps {
  item: PublicHighlightItem | PublicNoteItem
  position?: CardPosition
  onCopy: () => void
  /** Only for admins. */
  onDelete?: () => void
  onFocusLost: () => void
}

/** What somebody else shared: whose it is and what they wrote. Nothing here changes it. */
export function PublicCard({ item, position, onCopy, onDelete, onFocusLost }: PublicCardProps) {
  const { key, owner } = item
  useEffect(() => keepVisible(key), [key])
  const isHighlight = 'quote' in item
  const body = isHighlight ? item.note?.body : item.body
  return (
    <ReaderBar
      takeFocus
      label={
        isHighlight
          ? `Highlight dari ${owner.display_name}`
          : `Catatan halaman ${item.page} dari ${owner.display_name}`
      }
      className="min-w-64 flex-col"
      onFocusLost={onFocusLost}
    >
      <CardHeader position={position}>
        {isHighlight ? 'Ditandai oleh ' : `Catatan halaman ${item.page} dari `}
        <span className="font-semibold text-foreground">{owner.display_name}</span>
      </CardHeader>
      {body && <NoteText body={body} />}
      <div className="flex">
        <BarButton icon={Copy} onClick={onCopy}>
          Salin
        </BarButton>
        {onDelete && (
          <BarButton icon={Trash2} className="text-destructive" onClick={onDelete}>
            Hapus
          </BarButton>
        )}
      </div>
    </ReaderBar>
  )
}
