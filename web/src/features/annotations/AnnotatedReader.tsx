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
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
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
import { usePendingChanges } from '@/lib/pending'
import { HighlightCard, PageNoteCard } from './AnnotationCard'
import { AnnotationPanel } from './AnnotationPanel'
import { BookmarkSheet } from './BookmarkSheet'
import type {
  HighlightItem,
  Notice,
  NoteDraft,
  PageNoteItem,
  PublicHighlightItem,
  PublicNoteItem,
} from './data/types'
import { useAnnotations } from './data/useAnnotations'
import { usePublicLayer } from './data/usePublicLayer'
import {
  highlightAt,
  loadLastColor,
  overlaps,
  saveLastColor,
  useTextSelection,
  type HighlightColor,
} from './engine'
import { HighlightLayer } from './HighlightLayer'
import { NoteSheet, type NoteSubject } from './NoteSheet'
import { NoticeBar } from './NoticeBar'
import { PublicCard } from './PublicCard'
import type { ReaderLink } from './reader-link'
import { ReaderBar } from './ReaderBar'
import { SelectionBar } from './SelectionBar'

interface AnnotatedReaderProps extends Pick<
  PdfReaderProps,
  | 'title'
  | 'src'
  | 'local'
  | 'onLoad'
  | 'onPageChange'
  | 'onPagesShown'
  | 'onUserScroll'
  | 'onError'
  | 'toolbarStart'
> {
  userId: number
  bookId: number
  initialPage: number
  /** What to open instead, e.g. from the page with all annotations. */
  link?: ReaderLink | null
  /** The user has moved on from the place of `link`; only now `onPageChange` reports pages. */
  onLinkLeft?: () => void
  ref: RefObject<PdfReaderHandle | null>
}

/** What is open, among all annotations at that place: a passage can be marked by many people. */
interface Opened {
  keys: readonly string[]
  index: number
}

const NOTHING: readonly never[] = []

/** The reader with the user's own annotations and, on request, what others made public. */
export function AnnotatedReader(props: AnnotatedReaderProps) {
  const { userId, bookId, ref: reader, link, onLinkLeft, onLoad, onPageChange, ...rest } = props
  const root = useRef<HTMLDivElement>(null)
  const compact = useIsCompactReader()
  const { store, annotations, drafts, error, isFetching } = useAnnotations(userId, bookId)
  const { selection, take, clear } = useTextSelection(root)
  const [page, setPage] = useState(props.initialPage)
  const [color, setColor] = useState(loadLastColor)
  const publicLayer = usePublicLayer(userId, bookId)
  const isOffline = useOffline()
  const waiting = usePendingChanges(userId, bookId)
  const isAdmin = useCurrentUser().data?.role === 'admin'
  /** Whose card is open. */
  const [opened, setOpened] = useState<Opened | null>(null)
  /** What the admin is asked about; stays while the dialog fades out. */
  const [removing, setRemoving] = useState<PublicHighlightItem | PublicNoteItem | null>(null)
  const [isAsking, setAsking] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const [writing, setWriting] = useState<NoteSubject | null>(null)
  const [labelling, setLabelling] = useState<number | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  /** For screen readers only. */
  const [spoken, setSpoken] = useState('')
  /** The page of `link` is shown; its annotation opens when the annotations are there, too. */
  const [arrived, setArrived] = useState(false)
  const linkOpened = useRef(false)
  /** Where `link` leads, until the user leaves it: looking something up is not reading on. */
  const visited = useRef(link?.page ?? null)
  /** The panel was left by going to one of its entries. */
  const jumped = useRef(false)

  const highlights = annotations?.highlights
  const pageNotes = annotations?.pageNotes
  const publicHighlights = publicLayer.items?.highlights
  const publicNotes = publicLayer.items?.pageNotes
  /** Of highlights at the same distance the last one is hit: the user's own. */
  const allHighlights = useMemo(
    () => [...(publicHighlights ?? NOTHING), ...(highlights ?? NOTHING)],
    [publicHighlights, highlights],
  )
  const allNotes = useMemo(
    () => [...(pageNotes ?? NOTHING), ...(publicNotes ?? NOTHING)],
    [publicNotes, pageNotes],
  )

  // Some may have been deleted or withdrawn since.
  const keysHere = opened?.keys.filter(
    (key, index) =>
      index === opened.index || [...allHighlights, ...allNotes].some((other) => other.key === key),
  )
  const activeKey = opened?.keys[opened.index] ?? null
  const isActive = ({ key }: { key: string }) => !selection && key === activeKey
  const active = highlights?.find(isActive)
  const activeNote = pageNotes?.find(isActive)
  const activePublic = publicHighlights?.find(isActive) ?? publicNotes?.find(isActive)
  const position =
    activeKey && keysHere && keysHere.length > 1
      ? {
          index: keysHere.indexOf(activeKey),
          count: keysHere.length,
          onChange: (index: number) => setOpened({ keys: keysHere, index }),
        }
      : undefined

  const showNotice = useCallback(
    (next: Notice) => {
      setNotice(next)
      reader.current?.hideControls()
    },
    [reader],
  )
  const closeNotice = useCallback(() => setNotice(null), [])
  useEffect(
    () =>
      store.listen((next) => {
        // A sheet, such as the panel on phones, covers the notice.
        const isCovered = document.querySelector('[data-slot="sheet-content"]') !== null
        if (next.late && isCovered) toast.info(next.late)
        else showNotice(next)
      }),
    [store, showNotice],
  )

  const focusDocument = useCallback(() => reader.current?.focusDocument(), [reader])
  const open = useCallback(
    (key: string) => {
      reader.current?.hideControls()
      setNotice(null)
      const highlight = allHighlights.find((other) => other.key === key)
      const note = allNotes.find((other) => other.key === key)
      const here = highlight
        ? allHighlights.filter((other) => overlaps(other, highlight))
        : allNotes.filter((other) => other.page === note?.page)
      setOpened({ keys: [key, ...here.flatMap((o) => (o.key === key ? [] : [o.key]))], index: 0 })
    },
    [reader, allHighlights, allNotes],
  )
  const openPanel = useCallback(() => {
    jumped.current = false
    setOpened(null)
    setPanelOpen(true)
  }, [])

  const isBarOpen = Boolean(selection ?? active ?? activeNote ?? activePublic)
  const closeBar = useEffectEvent(() => {
    if (selection) clear()
    else setOpened(null)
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
    () => allHighlights.map((highlight) => ({ ...highlight, id: highlight.key })),
    [allHighlights],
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
          notes={allNotes.filter((note) => note.page === context.pageNumber)}
          onOpen={open}
        />
      </>
    ),
    [layer, allNotes, activeKey, open],
  )
  const onPageTap = (point: PagePoint) => {
    const hit = highlightAt(allHighlights, point)
    if (hit) open(hit.key)
    else setOpened(null)
    return Boolean(hit ?? active ?? activeNote ?? activePublic)
  }

  // ---- Selected text --------------------------------------------------------------------------

  /** Null when the text could not be read; the selection then stays for another try. */
  const highlightSelection = (): NoteSubject | null => {
    const selected = take()
    if (selected.length === 0) return null
    const usedKeyboard = document.activeElement?.closest('[data-reader-bar]')
    setNotice(null) // before the store has something to say
    const [key] = store.addHighlights(selected, color)
    clear()
    setOpened(null)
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
    setOpened(null)
    if (compact) setPanelOpen(false)
    setWriting(subject)
  }
  const openDraft = (draft: NoteDraft) => {
    const target = store.reopenDraft(draft)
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
  const openLinked = useEffectEvent(() => {
    if (!link?.key || !annotations) return
    const highlight = annotations.highlights.find(({ key }) => key === link.key)
    const note = annotations.pageNotes.find(({ key }) => key === link.key)
    // What is stored on this device may be older than the link.
    if (!highlight && !note && isFetching) return
    linkOpened.current = true
    // Leafed on meanwhile: do not pull the user back.
    if (page !== link.page && page !== props.initialPage) return
    // The address may name another page than the one of the annotation.
    if (visited.current !== null) visited.current = (highlight ?? note)?.page ?? visited.current
    if (highlight) openHighlight(highlight)
    else if (note) openNote(note)
    else showNotice({ tone: 'info', text: 'Anotasi itu sudah dihapus.' })
  })
  useEffect(() => {
    if (arrived && !linkOpened.current) openLinked()
  }, [arrived, annotations, isFetching])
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
          if (!link || arrived) return
          reader.current?.goToPage(link.page, { offerReturn: true })
          setArrived(true)
        }}
        onPageChange={(next, pageCount) => {
          setPage(next)
          if (visited.current !== null) {
            if (next === Math.min(visited.current, pageCount)) return
            visited.current = null
            onLinkLeft?.()
          }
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
            drafts={drafts}
            error={isFetching ? null : error}
            publicLayer={publicLayer}
            waiting={isOffline || store.isDetached ? waiting : 0}
            onReload={() => void store.refresh()}
            page={page}
            onOpenHighlight={openHighlight}
            onOpenNote={openNote}
            onOpenDraft={openDraft}
            onAddNote={() => write({ target: store.newPageNote(page), page })}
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
            position={position}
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
            position={position}
            onNote={() => {
              const { id, page, target } = activeNote
              write({ target: target ?? { kind: 'note', id }, page })
            }}
            onCopy={() => copy(activeNote.body)}
            onPublic={(isPublic) => {
              const { id, target } = activeNote
              if (target) store.setWaitingNotePublic(target, isPublic)
              else store.setPageNotePublic(id, isPublic)
            }}
            onDelete={() => {
              const { id, target } = activeNote
              if (target) store.removeWaitingNote(target)
              else store.removePageNote(id)
            }}
            onFocusLost={focusDocument}
          />
        )}
        {activePublic && (
          <PublicCard
            key={activePublic.key}
            item={activePublic}
            position={position}
            onCopy={() => copy('quote' in activePublic ? activePublic.quote : activePublic.body)}
            onDelete={
              isAdmin
                ? () => {
                    setRemoving(activePublic)
                    setAsking(true)
                  }
                : undefined
            }
            onFocusLost={focusDocument}
          />
        )}
        <ConfirmDialog
          destructive
          open={isAsking}
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            if (!removing) return
            const removed = await publicLayer.remove(removing)
            setOpened(null)
            const text = removed ? `${describe(removing)} dihapus.` : 'Sudah tidak publik lagi.'
            showNotice({ tone: 'info', text })
          }}
          title={removing ? `Hapus ${describe(removing).toLowerCase()}?` : ''}
          description={
            removing && (
              <>
                {!('quote' in removing)
                  ? 'Catatan ini'
                  : removing.note
                    ? 'Highlight dan catatannya'
                    : 'Highlight ini'}{' '}
                hilang untuk semua orang, juga dari akun {removing.owner.display_name}. Tidak bisa
                diurungkan.
              </>
            )
          }
          confirmLabel="Hapus"
        />
        <NoticeBar notice={notice} hidden={isBarOpen} onClose={closeNotice} />

        <NoteSheet
          store={store}
          subject={writing}
          highlight={highlights?.find(
            ({ key }) => writing?.target.kind === 'highlight' && key === writing.target.key,
          )}
          pageNote={pageNotes?.find(({ id, target }) =>
            writing?.target.kind === 'note'
              ? id === writing.target.id
              : target && JSON.stringify(target) === JSON.stringify(writing?.target),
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

const describe = (item: PublicHighlightItem | PublicNoteItem) =>
  'quote' in item ? 'Highlight publik' : 'Catatan publik'

interface PageNoteMarkProps {
  notes: readonly PageNoteItem[]
  onOpen: (key: string) => void
}

/** In the corner of a page that has notes about it; otherwise nobody would find them again. */
function PageNoteMark({ notes, onOpen }: PageNoteMarkProps) {
  if (notes.length === 0) return null
  return (
    <button
      type="button"
      aria-label={notes.length === 1 ? 'Catatan halaman' : `${notes.length} catatan halaman`}
      className="pointer-events-auto absolute top-0 right-0 grid size-11 place-items-center"
      onClick={() => onOpen(notes[0].key)}
    >
      <span className="flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-full bg-popover px-1.5 text-xs font-semibold text-primary shadow-sm">
        <NotebookPen aria-hidden="true" className="size-4" />
        {notes.length > 1 && notes.length}
      </span>
    </button>
  )
}
