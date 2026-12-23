import { Bookmark, CloudOff, CircleHelp, Globe, NotebookPen, Pencil, Trash2 } from 'lucide-react'
import { memo, useMemo, type ReactNode } from 'react'
import { errorMessage } from '@/api/errors'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type {
  Annotations,
  Bookmark as BookmarkItem,
  HighlightItem,
  NoteDraft,
  PageNoteItem,
} from './data/types'
import { plainText } from './markdown/parse'

type Item = { note: PageNoteItem; page: number } | { highlight: HighlightItem; page: number }

interface AnnotationPanelProps {
  annotations: Annotations | null
  drafts: readonly NoteDraft[]
  /** Why the annotations are not there. */
  error: unknown
  onReload: () => void
  /** The page being read. */
  page: number
  onOpenHighlight: (highlight: HighlightItem) => void
  onOpenNote: (note: PageNoteItem) => void
  onOpenDraft: (draft: NoteDraft) => void
  onAddNote: () => void
  onRetry: () => void
  onOpenBookmark: (page: number) => void
  onLabelBookmark: (page: number) => void
  onRemoveBookmark: (page: number) => void
}

/** Everything the user has marked in this book, in reading order. Contents of a `ReaderPanel`. */
export function AnnotationPanel(props: AnnotationPanelProps) {
  const { annotations, drafts, error } = props
  const items = useMemo((): Item[] => {
    if (!annotations) return []
    const notes = annotations.pageNotes.map((note) => ({ note, page: note.page }))
    const highlights = annotations.highlights.map((highlight) => ({
      highlight,
      page: highlight.page,
    }))
    // The sort is stable: notes about a page come before the highlights on it.
    return [...notes, ...highlights].sort((a, b) => a.page - b.page)
  }, [annotations])

  if (!annotations) {
    return error ? (
      <div role="alert" className="grid justify-items-center gap-3 px-6 py-10 text-center">
        <p>Anotasi gagal dimuat. {errorMessage(error)}</p>
        <Button variant="outline" className="rounded-full" onClick={props.onReload}>
          Coba lagi
        </Button>
      </div>
    ) : (
      <p role="status" className="px-6 py-10 text-center text-muted-foreground">
        Memuat anotasi…
      </p>
    )
  }
  const unsaved = annotations.highlights.filter((highlight) => highlight.unsaved).length
  return (
    <Tabs defaultValue="highlight" className="min-h-0 flex-1 gap-2">
      <TabsList className="mx-5 w-auto shrink-0">
        <TabsTrigger value="highlight">Highlight & Catatan</TabsTrigger>
        <TabsTrigger value="bookmark">Bookmark</TabsTrigger>
      </TabsList>
      <TabsContent value="highlight" className={LIST}>
        <div className="px-2.5 pt-1 pb-2">
          <Button
            variant="outline"
            size="sm"
            className="w-full rounded-full"
            onClick={props.onAddNote}
          >
            <NotebookPen aria-hidden="true" />
            Tulis catatan halaman {props.page}
          </Button>
        </div>
        {unsaved > 0 && (
          <div className="mx-2.5 mb-2 flex items-center gap-2 rounded-xl bg-secondary py-1 pr-1 pl-3 text-sm">
            <CloudOff aria-hidden="true" className="size-4 shrink-0 text-destructive" />
            <span className="flex-1">{unsaved} highlight belum tersimpan</span>
            <Button variant="ghost" size="sm" className="rounded-full" onClick={props.onRetry}>
              Coba lagi
            </Button>
          </div>
        )}
        {drafts.length > 0 && (
          <section aria-labelledby="note-drafts" className="mb-2">
            <h3 id="note-drafts" className="px-2.5 pt-1 text-xs text-muted-foreground">
              Draf, hanya di perangkat ini
            </h3>
            <ul>
              {drafts.map((draft) => (
                <li key={JSON.stringify(draft.target)}>
                  <button type="button" className={ROW} onClick={() => props.onOpenDraft(draft)}>
                    <Pencil aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
                    <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{draft.body}</span>
                    <PageNumber page={draft.page} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {items.length === 0 && drafts.length === 0 && (
          <Hint>
            Tahan atau seret teks di halaman, lalu pilih Tandai. Highlight dan catatan Anda terkumpul
            di sini.
          </Hint>
        )}
        <ul>
          {items.map((item) =>
            'note' in item ? (
              <NoteRow key={item.note.key} note={item.note} onOpen={props.onOpenNote} />
            ) : (
              <HighlightRow
                key={item.highlight.key}
                highlight={item.highlight}
                onOpen={props.onOpenHighlight}
              />
            ),
          )}
        </ul>
      </TabsContent>
      <TabsContent value="bookmark" className={LIST}>
        {annotations.bookmarks.length === 0 && (
          <Hint>Ketuk ikon bookmark di atas halaman untuk menyimpan tempatnya di sini.</Hint>
        )}
        <ul>
          {annotations.bookmarks.map((bookmark) => (
            <BookmarkRow
              key={bookmark.page}
              bookmark={bookmark}
              onOpen={props.onOpenBookmark}
              onLabel={props.onLabelBookmark}
              onRemove={props.onRemoveBookmark}
            />
          ))}
        </ul>
      </TabsContent>
    </Tabs>
  )
}

const LIST = 'overflow-y-auto overscroll-contain px-2.5 pb-5'
const ROW =
  'flex w-full gap-3 rounded-lg px-2.5 py-2.5 text-left hover:bg-accent -outline-offset-2'
/** A book can have a thousand rows; the browser skips laying out those out of sight. */
const LAZY = '[content-visibility:auto] [contain-intrinsic-size:auto_5rem]'

const HighlightRow = memo(function HighlightRow(props: {
  highlight: HighlightItem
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
        <PageNumber page={highlight.page} isPublic={highlight.is_public} unsure={highlight.unsure} />
      </button>
    </li>
  )
})

const NoteRow = memo(function NoteRow(props: {
  note: PageNoteItem
  onOpen: (note: PageNoteItem) => void
}) {
  const { note, onOpen } = props
  return (
    <li className={LAZY}>
      <button type="button" className={ROW} onClick={() => onOpen(note)}>
        <NotebookPen aria-hidden="true" className="mt-1 size-4 shrink-0 text-primary" />
        <span className="line-clamp-4 min-w-0 flex-1 wrap-anywhere leading-relaxed">
          <span className="sr-only">Catatan halaman: </span>
          {plainText(note.body)}
        </span>
        <PageNumber page={note.page} isPublic={note.is_public} unsure={note.unsure} />
      </button>
    </li>
  )
})

const BookmarkRow = memo(function BookmarkRow(props: {
  bookmark: BookmarkItem
  onOpen: (page: number) => void
  onLabel: (page: number) => void
  onRemove: (page: number) => void
}) {
  const { page, label } = props.bookmark
  return (
    <li className={`flex items-center ${LAZY}`}>
      <button
        type="button"
        className={`${ROW} min-h-11 min-w-0 flex-1 items-center`}
        onClick={() => props.onOpen(page)}
      >
        <Bookmark aria-hidden="true" className="size-4 shrink-0 fill-current text-primary" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 wrap-anywhere">{label || `Halaman ${page}`}</span>
          {label && <span className="text-[0.8125rem] text-muted-foreground">Halaman {page}</span>}
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground"
        aria-label={`${label ? 'Ubah' : 'Beri'} label bookmark halaman ${page}`}
        onClick={() => props.onLabel(page)}
      >
        <Pencil aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="text-muted-foreground"
        aria-label={`Hapus bookmark halaman ${page}`}
        onClick={() => props.onRemove(page)}
      >
        <Trash2 aria-hidden="true" />
      </Button>
    </li>
  )
})

interface PageNumberProps {
  page: number
  isPublic?: boolean
  /** Whether others can see it is not known at the moment. */
  unsure?: boolean
}

function PageNumber({ page, isPublic = false, unsure = false }: PageNumberProps) {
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

function Hint({ children }: { children: ReactNode }) {
  return <p className="px-6 py-10 text-center text-muted-foreground">{children}</p>
}
