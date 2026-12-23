import { CircleHelp, Globe, NotebookPen } from 'lucide-react'
import { memo, type ReactNode } from 'react'
import type { HighlightItem, PageNoteItem, PublicHighlightItem, PublicNoteItem } from './data/types'
import { plainText } from './markdown/parse'

export const ROW =
  'flex w-full gap-3 rounded-lg px-2.5 py-2.5 text-left hover:bg-accent -outline-offset-2'
/** A book can have a thousand rows; the browser skips laying out those out of sight. */
export const LAZY = '[content-visibility:auto] [contain-intrinsic-size:auto_5rem]'

export const HighlightRow = memo(function HighlightRow(props: {
  highlight: HighlightItem | PublicHighlightItem
  onOpen: (highlight: HighlightItem) => void
}) {
  const { highlight, onOpen } = props
  return (
    <li className={LAZY}>
      <button type="button" className={ROW} onClick={() => onOpen(highlight)}>
        <span
          aria-hidden="true"
          className="w-1 shrink-0 rounded-full"
          style={{ backgroundColor: `var(--highlight-${highlight.color})` }}
        />
        <span className="min-w-0 flex-1">
          {'owner' in highlight && <Owner name={highlight.owner.display_name} />}
          <span className="line-clamp-3 wrap-anywhere leading-relaxed">{highlight.quote}</span>
          {highlight.note && (
            <span className="mt-1 line-clamp-4 wrap-anywhere text-[0.8125rem] text-muted-foreground">
              <span className="sr-only">Catatan: </span>
              {plainText(highlight.note.body)}
            </span>
          )}
          {highlight.unsaved && (
            <span className="mt-1 block text-xs text-destructive">Belum tersimpan</span>
          )}
        </span>
        <PageNumber
          page={highlight.page}
          isPublic={highlight.is_public && !('owner' in highlight)}
          unsure={highlight.unsure}
        />
      </button>
    </li>
  )
})

export const NoteRow = memo(function NoteRow(props: {
  note: PageNoteItem | PublicNoteItem
  onOpen: (note: PageNoteItem) => void
}) {
  const { note, onOpen } = props
  return (
    <li className={LAZY}>
      <button type="button" className={ROW} onClick={() => onOpen(note)}>
        <NotebookPen aria-hidden="true" className="mt-1 size-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1">
          {'owner' in note && <Owner name={note.owner.display_name} />}
          <span className="line-clamp-4 leading-relaxed wrap-anywhere">
            <span className="sr-only">Catatan halaman: </span>
            {plainText(note.body)}
          </span>
        </span>
        <PageNumber page={note.page} isPublic={note.is_public && !('owner' in note)} unsure={note.unsure} />
      </button>
    </li>
  )
})

function Owner({ name }: { name: string }) {
  return <span className="block truncate text-[0.8125rem] font-semibold">{name}</span>
}

interface PageNumberProps {
  page: number
  isPublic?: boolean
  /** Whether others can see it is not known at the moment. */
  unsure?: boolean
}

export function PageNumber({ page, isPublic = false, unsure = false }: PageNumberProps) {
  const Icon = unsure ? CircleHelp : Globe
  return (
    <span className="flex shrink-0 flex-col items-end gap-1 text-muted-foreground tabular-nums">
      <span>
        <span className="sr-only">Halaman </span>
        {page}
      </span>
      {(isPublic || unsure) && (
        <>
          <Icon aria-hidden="true" className="size-3.5 text-primary" />
          <span className="sr-only">{unsure ? 'Belum pasti' : 'Publik'}</span>
        </>
      )}
    </span>
  )
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="px-6 py-10 text-center text-muted-foreground">{children}</p>
}
