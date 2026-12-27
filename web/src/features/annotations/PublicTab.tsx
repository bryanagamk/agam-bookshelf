import { useId, useMemo } from 'react'
import { errorMessage } from '@/api/errors'
import { Button } from '@/components/ui/button'
import { useOffline } from '@/features/auth/use-offline'
import { Switch } from '@/components/ui/switch'
import { HighlightRow, Hint, NoteRow } from './AnnotationRows'
import type { HighlightItem, PageNoteItem } from './data/types'
import type { PublicLayer } from './data/usePublicLayer'
import { inReadingOrder } from './reading-order'

interface PublicTabProps {
  layer: PublicLayer
  onOpenHighlight: (highlight: HighlightItem) => void
  onOpenNote: (note: PageNoteItem) => void
}

/** The switch for the annotations of others, and a list of them. */
export function PublicTab({ layer, onOpenHighlight, onOpenNote }: PublicTabProps) {
  const { shown, items } = layer
  const id = useId()
  const rows = useMemo(() => (items ? inReadingOrder(items) : []), [items])
  return (
    <>
      <label className="flex cursor-pointer items-center justify-between gap-4 px-2.5 pt-1 pb-3">
        <span>
          <span className="block font-medium">Tampilkan anotasi publik</span>
          <span id={id} className="text-[0.8125rem] text-muted-foreground">
            Dari anggota lain, bergaris bawah di halaman.
          </span>
        </span>
        <Switch
          aria-label="Tampilkan anotasi publik"
          aria-describedby={id}
          checked={shown}
          onCheckedChange={layer.setShown}
        />
      </label>
      {shown && !items && <Loading layer={layer} />}
      {items && rows.length === 0 && (
        <Hint>Belum ada anggota lain yang membagikan anotasi di buku ini.</Hint>
      )}
      <ul>
        {rows.map((row) =>
          'note' in row ? (
            <NoteRow key={row.note.key} note={row.note} onOpen={onOpenNote} />
          ) : (
            <HighlightRow
              key={row.highlight.key}
              highlight={row.highlight}
              onOpen={onOpenHighlight}
            />
          ),
        )}
      </ul>
    </>
  )
}

function Loading({ layer }: { layer: PublicLayer }) {
  const isOffline = useOffline()
  if (isOffline) return <Hint>Anotasi publik tidak tersedia offline.</Hint>
  if (!layer.error || layer.isFetching) {
    return (
      <p role="status" className="px-6 py-10 text-center text-muted-foreground">
        Memuat anotasi publik…
      </p>
    )
  }
  return (
    <div role="alert" className="grid justify-items-center gap-3 px-6 py-10 text-center">
      <p>Anotasi publik gagal dimuat. {errorMessage(layer.error)}</p>
      <Button variant="outline" className="rounded-full" onClick={layer.refresh}>
        Coba lagi
      </Button>
    </div>
  )
}
