import { Bookmark, Highlighter, NotebookPen } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { errorMessage } from '@/api/errors'
import { Button } from '@/components/ui/button'
import {
  PdfReader,
  ReaderAction,
  ReaderPanel,
  useIsCompactReader,
  type PageOverlayContext,
  type PagePoint,
  type PdfReaderHandle,
  type PdfReaderProps,
} from '@/features/reader'
import { HighlightCard, PageNoteCard } from './AnnotationCard'
import { AnnotationPanel } from './AnnotationPanel'
import { BookmarkSheet } from './BookmarkSheet'
import type { HighlightItem, Notice, NoteDraft, NoteTarget, PageNoteItem } from './data/types'
import { useAnnotations } from './data/useAnnotations'
import {
  highlightAt,
  loadLastColor,
  saveLastColor,
  useTextSelection,
  type HighlightColor,
} from './engine'
import { HighlightLayer } from './HighlightLayer'
import { NoteSheet, type NoteSubject } from './NoteSheet'
import { NoticeBar } from './NoticeBar'
import { ReaderBar } from './ReaderBar'
import { SelectionBar } from './SelectionBar'

interface AnnotatedReaderProps extends Pick<
  PdfReaderProps,
  'title' | 'src' | 'onLoad' | 'onPageChange' | 'onError' | 'toolbarStart'
> {
  userId: number
  bookId: number
  initialPage: number
  ref: RefObject<PdfReaderHandle | null>
}

/** The reader with the user's own bookmarks, highlights and notes. */
export function AnnotatedReader(props: AnnotatedReaderProps) {
  const { userId, bookId, ref: reader, onLoad, onPageChange, ...rest } = props
  const root = useRef<HTMLDivElement>(null)
  const compact = useIsCompactReader()
  const { store, annotations, drafts, error, isFetching } = useAnnotations(userId, bookId)
  const { selection, take, clear } = useTextSelection(root)
  const [page, setPage] = useState(props.initialPage)
  const [color, setColor] = useState(loadLastColor)
  /** Key of the highlight or page note whose card is open. */
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [writing, setWriting] = useState<NoteSubject | null>(null)
  const [labelling, setLabelling] = useState<number | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  /** For screen readers only. */
  const [spoken, setSpoken] = useState('')
  /** The panel was left by going to one of its entries. */
  const jumped = useRef(false)

  const highlights = annotations?.highlights
  const pageNotes = annotations?.pageNotes
  const active = selection ? undefined : highlights?.find(({ key }) => key === activeKey)
  const activeNote = selection ? undefined : pageNotes?.find(({ key }) => key === activeKey)

  const showNotice = useCallback(
    (next: Notice) => {
      setNotice(next)
      reader.current?.hideControls()
    },
    [reader],
  )
  const closeNotice = useCallback(() => setNotice(null), [])
  useEffect(() => store.listen(showNotice), [store, showNotice])

  const focusDocument = useCallback(() => reader.current?.focusDocument(), [reader])
  const open = useCallback(
    (key: string) => {
      reader.current?.hideControls()
      setNotice(null)
      setActiveKey(key)
    },
    [reader],
  )
  const openPanel = useCallback(() => {
    jumped.current = false
    setActiveKey(null)
    setPanelOpen(true)
  }, [])

  const isBarOpen = Boolean(selection ?? active ?? activeNote)
  const closeBar = useEffectEvent(() => {
    if (selection) clear()
    else setActiveKey(null)
  })
  useEffect(() => {
    if (!isBarOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeBar()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isBarOpen])

  // ---- On the page ----------------------------------------------------------------------------

  const layer = useMemo(
    () => highlights?.map((highlight) => ({ ...highlight, id: highlight.key })) ?? [],
    [highlights],
  )
  const renderPageOverlay = useCallback(
    (context: PageOverlayContext) => (
      <>
        <HighlightLayer
          context={context}
          highlights={layer}
          activeId={activeKey}
          onOpen={(id) => open(String(id))}
        />
        <PageNoteMark
          notes={pageNotes?.filter((note) => note.page === context.pageNumber) ?? []}
          onOpen={open}
          onOpenPanel={openPanel}
        />
      </>
    ),
    [layer, pageNotes, activeKey, open, openPanel],
  )
  const onPageTap = (point: PagePoint) => {
    const hit = highlights && highlightAt(highlights, point)
    if (hit) open(hit.key)
    else setActiveKey(null)
    return Boolean(hit ?? active ?? activeNote)
  }

  // ---- Selected text --------------------------------------------------------------------------

  /** Null when the text could not be read; the selection then stays for another try. */
  const highlightSelection = (): NoteSubject | null => {
    const selected = take()
    if (selected.length === 0) return null
    const usedKeyboard = document.activeElement?.closest('[data-reader-bar]')
    const [key] = store.addHighlights(selected, color)
    clear()
    setActiveKey(null)
    setNotice(null)
    setSpoken('Teks ditandai.')
    // On to what was just made, instead of losing the place.
    if (usedKeyboard) {
      setTimeout(() => {
        const mark = root.current?.querySelector<HTMLElement>(`[data-annotation="${key}"]`)
        mark?.focus({ preventScroll: true })
      })
    }
    return { target: { kind: 'highlight', key }, page: selected[0].page, quote: selected[0].quote }
  }
  const copy = (text: string) => {
    const failed = () =>
      showNotice({ tone: 'error', text: 'Teks tidak bisa disalin di browser ini.' })
    if (!navigator.clipboard) return failed()
    navigator.clipboard
      .writeText(text)
      .then(() => showNotice({ tone: 'info', text: 'Teks disalin.' }), failed)
  }

  // ---- Notes ----------------------------------------------------------------------------------

  const write = (subject: NoteSubject) => {
    reader.current?.hideControls()
    setNotice(null)
    setActiveKey(null)
    if (compact) setPanelOpen(false)
    setWriting(subject)
  }
  const openDraft = (draft: NoteDraft) => {
    const target = findTarget(draft, highlights ?? [], pageNotes ?? [])
    if (target !== draft.target) {
      store.dropDraft(draft.target)
      store.putDraft({ ...draft, target })
    }
    write({ target, page: draft.page, quote: draft.quote })
  }

  // ---- Panel ----------------------------------------------------------------------------------

  // Stable, or a thousand rows render again with every page turned.
  const goTo = useCallback(
    (target: number, y?: number, key?: string) => {
      jumped.current = true
      reader.current?.goToPage(target, { y, offerReturn: true })
      if (compact) setPanelOpen(false)
      if (key) open(key)
    },
    [reader, compact, open],
  )
  const openHighlight = useCallback(
    // A little above the text, so that it does not start at the very edge.
    ({ page, rects, key }: HighlightItem) => goTo(page, Math.max(0, rects[0][1] - 0.15), key),
    [goTo],
  )
  const openNote = useCallback(({ page, key }: PageNoteItem) => goTo(page, 0, key), [goTo])
  const openBookmark = useCallback((target: number) => goTo(target), [goTo])
  const removeBookmark = useCallback((target: number) => store.removeBookmark(target), [store])

  const bookmarked = annotations?.bookmarks.some((bookmark) => bookmark.page === page) ?? false
  const toggleBookmark = () => {
    if (bookmarked) return store.removeBookmark(page)
    store.addBookmark(page)
    showNotice({
      tone: 'info',
      text: `Halaman ${page} diberi bookmark.`,
      action: { label: 'Beri label', run: () => setLabelling(page) },
    })
  }

  return (
    <div ref={root} className="h-full">
      <p role="status" className="sr-only">
        {selection?.status === 'ready' && annotations
          ? 'Teks terpilih. Tombol Tandai ada di bawah layar.'
          : spoken}
      </p>
      <PdfReader
        ref={reader}
        {...rest}
        onLoad={(info) => {
          setPage(info.page)
          onLoad?.(info)
        }}
        onPageChange={(next, pageCount) => {
          setPage(next)
          onPageChange?.(next, pageCount)
        }}
        renderPageOverlay={renderPageOverlay}
        onPageTap={onPageTap}
        toolbarEnd={
          <ReaderAction
            icon={Bookmark}
            label="Bookmark halaman ini"
            aria-pressed={bookmarked}
            disabled={!annotations}
            onClick={toggleBookmark}
          />
        }
        actions={
          <ReaderAction
            icon={Highlighter}
            label="Anotasi"
            aria-expanded={panelOpen}
            onClick={() => (panelOpen ? setPanelOpen(false) : openPanel())}
          />
        }
      >
        <ReaderPanel
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          title="Anotasi"
          side="right"
          returnToDocument={() => jumped.current}
          onFocusDocument={() => {
            const bar = root.current?.querySelector<HTMLElement>('[data-reader-bar]')
            if (bar) bar.focus({ preventScroll: true })
            else focusDocument()
          }}
        >
          <AnnotationPanel
            annotations={annotations}
            drafts={Object.values(drafts)}
            error={isFetching ? null : error}
            onReload={() => void store.refresh()}
            page={page}
            onOpenHighlight={openHighlight}
            onOpenNote={openNote}
            onOpenDraft={openDraft}
            onAddNote={() => write({ target: { kind: 'page', page }, page })}
            onRetry={() => void store.retryUnsaved()}
            onOpenBookmark={openBookmark}
            onLabelBookmark={setLabelling}
            onRemoveBookmark={removeBookmark}
          />
        </ReaderPanel>

        {selection && annotations && (
          <SelectionBar
            selection={selection}
            color={color}
            onHighlight={highlightSelection}
            onNote={() => {
              const subject = highlightSelection()
              if (subject) write(subject)
            }}
            onCopy={() => {
              const text = take().map(({ quote }) => quote)
              if (text.length === 0) return
              copy(text.join('\n'))
              clear()
            }}
            onFocusLost={focusDocument}
          />
        )}
        {selection && !annotations && (
          // Marking now could repeat what is there already.
          <ReaderBar label="Teks terpilih" onFocusLost={focusDocument}>
            <p role="status" className="px-4 py-2.5">
              {error && !isFetching
                ? `Anotasi gagal dimuat. ${errorMessage(error)}`
                : 'Memuat anotasi…'}
            </p>
            {error && !isFetching && (
              <Button variant="ghost" className="rounded-full" onClick={() => void store.refresh()}>
                Coba lagi
              </Button>
            )}
          </ReaderBar>
        )}
        {active && (
          <HighlightCard
            key={active.key}
            highlight={active}
            onColor={(next: HighlightColor) => {
              saveLastColor(next)
              setColor(next)
              store.setColor(active.key, next)
            }}
            onRetry={() => void store.retryUnsaved()}
            onNote={() => {
              const { key, page, quote } = active
              write({ target: { kind: 'highlight', key }, page, quote })
            }}
            onCopy={() => copy(active.quote)}
            onPublic={(isPublic) => store.setHighlightPublic(active.key, isPublic)}
            onDelete={() => store.removeHighlight(active.key)}
            onFocusLost={focusDocument}
          />
        )}
        {activeNote && (
          <PageNoteCard
            key={activeNote.key}
            note={activeNote}
            onNote={() => {
              const { id, page } = activeNote
              write({ target: { kind: 'note', id }, page })
            }}
            onCopy={() => copy(activeNote.body)}
            onPublic={(isPublic) => store.setPageNotePublic(activeNote.id, isPublic)}
            onDelete={() => store.removePageNote(activeNote.id)}
            onFocusLost={focusDocument}
          />
        )}
        <NoticeBar notice={notice} hidden={isBarOpen} onClose={closeNotice} />

        <NoteSheet
          store={store}
          subject={writing}
          highlight={highlights?.find(
            ({ key }) => writing?.target.kind === 'highlight' && key === writing.target.key,
          )}
          pageNote={pageNotes?.find(
            ({ id }) => writing?.target.kind === 'note' && id === writing.target.id,
          )}
          onClose={() => setWriting(null)}
          onResume={write}
          onNotice={showNotice}
        />
        <BookmarkSheet
          page={labelling}
          label={annotations?.bookmarks.find((bookmark) => bookmark.page === labelling)?.label ?? ''}
          onClose={() => setLabelling(null)}
          onSave={(label) => {
            if (labelling !== null) store.setBookmarkLabel(labelling, label)
            setLabelling(null)
          }}
        />
      </PdfReader>
    </div>
  )
}

/**
 * What a draft from an earlier visit belongs to now: its highlight may have been saved since under
 * another key, or be gone.
 */
function findTarget(
  { target, page, quote }: NoteDraft,
  highlights: readonly HighlightItem[],
  pageNotes: readonly PageNoteItem[],
): NoteTarget {
  if (target.kind === 'page') return target
  if (target.kind === 'note')
    return pageNotes.some(({ id }) => id === target.id) ? target : { kind: 'page', page }
  if (highlights.some(({ key }) => key === target.key)) return target
  const same = highlights.find((item) => item.page === page && item.quote === quote && !item.note)
  return same ? { kind: 'highlight', key: same.key } : { kind: 'page', page }
}

interface PageNoteMarkProps {
  notes: readonly PageNoteItem[]
  onOpen: (key: string) => void
  onOpenPanel: () => void
}

/** In the corner of a page that has notes of its own; otherwise nobody would find them again. */
function PageNoteMark({ notes, onOpen, onOpenPanel }: PageNoteMarkProps) {
  if (notes.length === 0) return null
  return (
    <button
      type="button"
      aria-label={notes.length === 1 ? 'Catatan halaman' : `${notes.length} catatan halaman`}
      className="pointer-events-auto absolute top-0 right-0 grid size-11 place-items-center"
      onClick={() => (notes.length === 1 ? onOpen(notes[0].key) : onOpenPanel())}
    >
      <span className="flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-full bg-popover px-1.5 text-xs font-semibold text-primary shadow-sm">
        <NotebookPen aria-hidden="true" className="size-4" />
        {notes.length > 1 && notes.length}
      </span>
    </button>
  )
}
