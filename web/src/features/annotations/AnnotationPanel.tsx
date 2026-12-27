import { Bookmark, CloudOff, NotebookPen, Pencil, Trash2 } from 'lucide-react'
import { memo, useMemo } from 'react'
import { errorMessage } from '@/api/errors'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PublicTab } from './PublicTab'
import type { PublicLayer } from './data/usePublicLayer'
import type {
  Annotations,
  Bookmark as BookmarkItem,
  HighlightItem,
  NoteDraft,
  PageNoteItem,
} from './data/types'
import { HighlightRow, Hint, LAZY, NoteRow, PageNumber, ROW } from './AnnotationRows'
import { inReadingOrder } from './reading-order'

interface AnnotationPanelProps {
  annotations: Annotations | null
  drafts: readonly NoteDraft[]
  publicLayer: PublicLayer
  /** Changes that wait for the connection. */
  waiting: number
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
  const items = useMemo(() => (annotations ? inReadingOrder(annotations) : []), [annotations])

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
      {props.waiting > 0 && (
        <p role="status" className="px-5 pb-1 text-sm text-muted-foreground">
          {props.waiting} perubahan dikirim begitu tersambung.
        </p>
      )}
      <TabsList className="mx-5 w-auto shrink-0 dense:mx-2.5 dense:*:px-1.5 dense:*:text-[0.8125rem]">
        <TabsTrigger value="highlight">Highlight & Catatan</TabsTrigger>
        <TabsTrigger value="bookmark">Bookmark</TabsTrigger>
        <TabsTrigger value="public">Publik</TabsTrigger>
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
      <TabsContent value="public" className={LIST}>
        <PublicTab
          layer={props.publicLayer}
          onOpenHighlight={props.onOpenHighlight}
          onOpenNote={props.onOpenNote}
        />
      </TabsContent>
    </Tabs>
  )
}

const LIST = 'overflow-y-auto overscroll-contain px-2.5 pb-5'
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
