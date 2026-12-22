import {
  Bookmark,
  ChevronLeft,
  Copy,
  Highlighter,
  NotebookPen,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BottomSheet } from '@/components/BottomSheet'
import { toast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
  PdfReader,
  ReaderAction,
  ReaderPanel,
  useIsCompactReader,
  type PageOverlayContext,
  type PdfReaderHandle,
} from '@/features/reader'
import { usePageTitle } from '@/lib/use-page-title'
import { cn } from '@/lib/utils'
import { bookFontReady, findText, readSelection, type SelectedText } from './anotasi'
import {
  bookPath,
  BOOKMARKS,
  BOOKS,
  HIGHLIGHT_COLORS,
  HIGHLIGHTS,
  preview,
  READABLE_ID,
  type Box,
  type HighlightColor,
  type SampleHighlight,
} from './data'

const BOOK = BOOKS.find((item) => item.id === READABLE_ID)!
/** iOS menghapus seleksi saat tombol disentuh; menu bertahan sebentar supaya kliknya sampai. */
const CLOSE_DELAY = 350

/** Reader asli, ditambah bookmark, highlight, dan catatan yang hanya disimpan selama halaman ini. */
export function Component() {
  usePageTitle(BOOK.title)
  const [params] = useSearchParams()
  const [initialPage] = useState(() => Number(params.get('hlm')) || BOOK.page)
  const [page, setPage] = useState(initialPage)
  const [bookmarks, setBookmarks] = useState(BOOKMARKS)
  const [highlights, setHighlights] = useState(HIGHLIGHTS)
  const [panelOpen, setPanelOpen] = useState(false)
  /** Yang sedang dikenai menu: teks yang baru diseleksi, atau highlight yang diketuk. */
  const [selected, setSelected] = useState<SelectedText | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [noteFor, setNoteFor] = useState<string | null>(null)
  const reader = useRef<PdfReaderHandle>(null)
  const compact = useIsCompactReader()

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const onSelectionChange = () => {
      clearTimeout(timer)
      const next = readSelection()
      if (next) {
        setSelected(next)
        setActiveId(null)
      } else {
        timer = setTimeout(() => setSelected(null), CLOSE_DELAY)
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelectionChange)
    }
  }, [])

  const active = highlights.find((item) => item.id === activeId)
  const closeMenu = () => {
    setSelected(null)
    setActiveId(null)
    document.getSelection()?.removeAllRanges()
  }
  const update = (id: string, change: Partial<SampleHighlight>) =>
    setHighlights((old) => old.map((item) => (item.id === id ? { ...item, ...change } : item)))
  const create = (color: HighlightColor): string | null => {
    if (!selected) return null
    const id = crypto.randomUUID?.() ?? String(Math.random())
    setHighlights((old) => [...old, { id, color, note: '', ...selected }])
    return id
  }
  const onColor = (color: HighlightColor) => {
    if (active) update(active.id, { color })
    else create(color)
    closeMenu()
  }
  const onNote = () => {
    const id = active?.id ?? create('yellow')
    closeMenu()
    setNoteFor(id)
  }
  const onCopy = () => {
    const text = active?.text ?? selected?.text ?? ''
    closeMenu()
    navigator.clipboard?.writeText(text).then(
      () => toast.success('Teks disalin.'),
      () => toast.error('Teks tidak bisa disalin di browser ini.'),
    )
  }
  const onDelete = () => {
    if (!active) return
    setHighlights((old) => old.filter((item) => item.id !== active.id))
    closeMenu()
  }

  const openMenu = useCallback((id: string) => {
    reader.current?.hideControls()
    setActiveId(id)
  }, [])
  const emphasized = noteFor ?? activeId
  const renderOverlay = useCallback(
    (context: PageOverlayContext) => (
      <HighlightLayer
        context={context}
        highlights={highlights.filter((item) => item.page === context.pageNumber)}
        emphasized={emphasized}
        onOpen={openMenu}
      />
    ),
    [highlights, emphasized, openMenu],
  )

  const bookmarked = bookmarks.includes(page)
  const goTo = (target: number, y?: number) => {
    reader.current?.goToPage(target, { y, offerReturn: true })
    if (compact) setPanelOpen(false)
  }
  const noted = highlights.find((item) => item.id === noteFor)

  return (
    <main id="main" tabIndex={-1} className="h-dvh outline-none">
      <h1 className="sr-only">{BOOK.title}</h1>
      <PdfReader
        ref={reader}
        src={preview.pdf}
        title={BOOK.title}
        initialPage={initialPage}
        onPageChange={setPage}
        renderPageOverlay={renderOverlay}
        toolbarStart={
          <ReaderAction asChild icon={ChevronLeft} label="Kembali ke detail buku">
            <Link to={bookPath(BOOK.id)} />
          </ReaderAction>
        }
        toolbarEnd={
          <ReaderAction
            icon={Bookmark}
            label={bookmarked ? 'Hapus bookmark' : 'Bookmark halaman ini'}
            aria-pressed={bookmarked}
            onClick={() =>
              setBookmarks((old) =>
                bookmarked ? old.filter((other) => other !== page) : [...old, page],
              )
            }
          />
        }
        actions={
          <ReaderAction
            icon={Highlighter}
            label="Anotasi"
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen(!panelOpen)}
          />
        }
      >
        <ReaderPanel
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          title="Anotasi"
          side="right"
        >
          <AnnotationList highlights={highlights} bookmarks={bookmarks} onGoTo={goTo} />
        </ReaderPanel>
        {(selected || active) && (
          <HighlightMenu
            color={active?.color}
            onColor={onColor}
            onNote={onNote}
            hasNote={Boolean(active?.note)}
            onCopy={onCopy}
            onDelete={active ? onDelete : undefined}
            onClose={closeMenu}
          />
        )}
        <BottomSheet
          open={noted !== undefined}
          onClose={() => setNoteFor(null)}
          title="Catatan"
          overlay="clear"
        >
          {noted && (
            <NoteForm
              highlight={noted}
              onSave={(note) => {
                update(noted.id, { note })
                setNoteFor(null)
              }}
            />
          )}
        </BottomSheet>
      </PdfReader>
    </main>
  )
}

interface HighlightLayerProps {
  context: PageOverlayContext
  highlights: SampleHighlight[]
  emphasized: string | null
  onOpen: (id: string) => void
}

function HighlightLayer({ context, highlights, emphasized, onOpen }: HighlightLayerProps) {
  const { textLayer, textLayerStatus } = context
  const [fontReady, setFontReady] = useState(false)
  useEffect(() => {
    let current = true
    void bookFontReady.finally(() => current && setFontReady(true))
    return () => {
      current = false
    }
  }, [])
  const quotes = highlights.filter((item) => item.boxes.length === 0)
  const wanted = JSON.stringify(quotes.map(({ id, text }) => [id, text]))
  const found = useMemo<Record<string, Box[]>>(() => {
    if (!fontReady || !textLayer || textLayerStatus !== 'ready') return {}
    const entries = JSON.parse(wanted) as [id: string, text: string][]
    return Object.fromEntries(entries.map(([id, text]) => [id, findText(textLayer, text)]))
  }, [fontReady, textLayer, textLayerStatus, wanted])

  return highlights.map((item) => (
    <button
      key={item.id}
      type="button"
      aria-label={`Highlight: ${item.text}`}
      className="group/mark static"
      onClick={() => onOpen(item.id)}
    >
      {(item.boxes.length > 0 ? item.boxes : (found[item.id] ?? [])).map((box, index) => (
        <span
          key={index}
          data-overlay-blend
          className="pointer-events-auto absolute rounded-[3px] group-focus-visible/mark:outline-2"
          style={{
            left: `${box.x * 100}%`,
            top: `${box.y * 100}%`,
            width: `${box.width * 100}%`,
            height: `${box.height * 100}%`,
            backgroundColor: `color-mix(in oklab, var(--highlight-${item.color}) ${
              emphasized === item.id ? 85 : 50
            }%, transparent)`,
          }}
        />
      ))}
    </button>
  ))
}

interface HighlightMenuProps {
  color?: HighlightColor
  hasNote: boolean
  onColor: (color: HighlightColor) => void
  onNote: () => void
  onCopy: () => void
  /** Hanya untuk highlight yang sudah ada. */
  onDelete?: () => void
  onClose: () => void
}

/** Di bawah layar: menu bawaan iOS muncul tepat di atas teks yang diseleksi. */
function HighlightMenu(props: HighlightMenuProps) {
  const { onClose } = props
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !readSelection()) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [onClose])
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+0.75rem)] z-20 flex justify-center px-2">
      <div
        ref={menu}
        role="toolbar"
        aria-label="Tandai teks"
        className="agam-float pointer-events-auto flex max-w-full animate-in items-center rounded-[1.75rem] px-1.5 py-1 select-none fade-in-0 slide-in-from-bottom-3"
        // Menjaga seleksi tetap ada saat tombol ditekan dengan mouse.
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        {HIGHLIGHT_COLORS.map(({ id, label }) => (
          <Button
            key={id}
            variant="ghost"
            size="icon"
            className="rounded-full max-[23.75rem]:w-10 dense:size-10"
            aria-label={`Tandai ${label.toLowerCase()}`}
            aria-pressed={props.color === id}
            onClick={() => props.onColor(id)}
          >
            <span
              className={cn(
                'size-6 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]',
                props.color === id && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover',
              )}
              style={{ backgroundColor: `var(--highlight-${id})` }}
            />
          </Button>
        ))}
        <span aria-hidden className="mx-1 h-8 w-px bg-border" />
        <MenuButton icon={NotebookPen} onClick={props.onNote}>
          Catatan
        </MenuButton>
        <MenuButton icon={Copy} onClick={props.onCopy}>
          Salin
        </MenuButton>
        {props.onDelete && (
          <MenuButton icon={Trash2} onClick={props.onDelete} className="text-destructive">
            Hapus
          </MenuButton>
        )}
      </div>
    </div>
  )
}

function MenuButton(props: {
  icon: LucideIcon
  onClick: () => void
  className?: string
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      className={cn(
        'h-12 min-w-13 flex-col gap-1 rounded-2xl px-1.5 text-[0.6875rem] dense:h-12 dense:px-2',
        props.className,
      )}
      onClick={props.onClick}
    >
      <props.icon aria-hidden className="size-4.5" />
      <span className="leading-none">{props.children}</span>
    </Button>
  )
}

function NoteForm(props: { highlight: SampleHighlight; onSave: (note: string) => void }) {
  const { highlight, onSave } = props
  const [note, setNote] = useState(highlight.note)
  return (
    <form
      className="grid gap-4 px-5 pb-5"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(note.trim())
      }}
    >
      <blockquote
        className="line-clamp-2 border-l-3 pl-3 text-muted-foreground"
        style={{ borderColor: `var(--highlight-${highlight.color})` }}
      >
        {highlight.text}
      </blockquote>
      <Textarea
        autoFocus
        aria-label="Catatan"
        placeholder="Tulis catatan…"
        rows={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <Button type="submit" className="rounded-full">
        Simpan
      </Button>
    </form>
  )
}

function AnnotationList(props: {
  highlights: SampleHighlight[]
  bookmarks: number[]
  onGoTo: (page: number, y?: number) => void
}) {
  const highlights = props.highlights.toSorted((a, b) => a.page - b.page)
  const bookmarks = props.bookmarks.toSorted((a, b) => a - b)
  const row =
    'flex w-full gap-3 rounded-lg px-2.5 py-2.5 text-left hover:bg-accent -outline-offset-2'
  return (
    <Tabs defaultValue="highlight" className="min-h-0 flex-1 gap-2">
      <TabsList className="mx-5 w-auto">
        <TabsTrigger value="highlight">Highlight</TabsTrigger>
        <TabsTrigger value="bookmark">Bookmark</TabsTrigger>
      </TabsList>
      <TabsContent value="highlight" className="overflow-y-auto overscroll-contain px-2.5 pb-5">
        {highlights.length === 0 && (
          <Hint>Tahan atau seret teks di halaman, lalu pilih warnanya.</Hint>
        )}
        <ul>
          {highlights.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={row}
                onClick={() => props.onGoTo(item.page, Math.max(0, (item.boxes[0]?.y ?? 0) - 0.15))}
              >
                <span
                  aria-hidden
                  className="w-1 shrink-0 rounded-full"
                  style={{ backgroundColor: `var(--highlight-${item.color})` }}
                />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-3 leading-relaxed">{item.text}</span>
                  {item.note && (
                    <span className="mt-1 block text-[0.8125rem] text-muted-foreground">
                      {item.note}
                    </span>
                  )}
                </span>
                <PageNumber page={item.page} />
              </button>
            </li>
          ))}
        </ul>
      </TabsContent>
      <TabsContent value="bookmark" className="overflow-y-auto overscroll-contain px-2.5 pb-5">
        {bookmarks.length === 0 && <Hint>Belum ada halaman yang diberi bookmark.</Hint>}
        <ul>
          {bookmarks.map((target) => (
            <li key={target}>
              <button
                type="button"
                className={cn(row, 'min-h-11 items-center')}
                onClick={() => props.onGoTo(target)}
              >
                <Bookmark aria-hidden className="size-4 fill-current text-primary" />
                <span className="flex-1">Halaman {target}</span>
              </button>
            </li>
          ))}
        </ul>
      </TabsContent>
    </Tabs>
  )
}

function PageNumber({ page }: { page: number }) {
  return (
    <span className="text-muted-foreground tabular-nums">
      <span className="sr-only">Halaman </span>
      {page}
    </span>
  )
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="px-6 py-10 text-center text-muted-foreground">{children}</p>
}
