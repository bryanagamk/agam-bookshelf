import { FileText, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import {
  PdfReader,
  type PageOverlayContext,
  type PagePoint,
  type PdfReaderHandle,
} from '@/features/reader'
import {
  HIGHLIGHT_COLORS,
  highlightAt,
  loadLastColor,
  saveLastColor,
  useTextSelection,
  type HighlightColor,
} from '../engine'
import { HighlightLayer, type PageHighlight } from '../HighlightLayer'
import { ReaderBar } from '../ReaderBar'
import { SelectionBar } from '../SelectionBar'
import { SAMPLES } from './samples'

/**
 * Dev-only page at `/dev/highlight` for trying the highlight engine, also on phones. Highlights
 * live until the page is reloaded. `?dokumen=<id>` picks a sample, `?src=<url>` any other PDF.
 */
export function Component() {
  const [params] = useState(() => new URLSearchParams(window.location.search))
  const [sampleId, setSampleId] = useState(params.get('dokumen') ?? SAMPLES[0].id)
  const sample = SAMPLES.find(({ id }) => id === sampleId) ?? SAMPLES[0]
  const src = params.get('src')
  return (
    <main id="main" tabIndex={-1} className="h-dvh outline-none">
      <h1 className="sr-only">Uji highlight</h1>
      <HighlightReader
        key={sample.id}
        title={src ? 'Uji highlight' : sample.label}
        src={src ?? sample.src}
        initialPage={Number(params.get('page')) || sample.page}
        menuItems={SAMPLES.map(({ id, label }) => (
          <DropdownMenuItem key={id} onSelect={() => setSampleId(id)}>
            <FileText aria-hidden="true" />
            {label}
          </DropdownMenuItem>
        ))}
      />
    </main>
  )
}

type HighlightReaderProps = Pick<
  Parameters<typeof PdfReader>[0],
  'title' | 'src' | 'initialPage' | 'menuItems'
>

function HighlightReader(props: HighlightReaderProps) {
  const root = useRef<HTMLDivElement>(null)
  const reader = useRef<PdfReaderHandle>(null)
  const { selection, take, clear } = useTextSelection(root)
  const [highlights, setHighlights] = useState<PageHighlight[]>([])
  const [color, setColor] = useState(loadLastColor)
  const [activeId, setActiveId] = useState<PageHighlight['id'] | null>(null)
  const active = highlights.find(({ id }) => id === activeId)

  const open = useCallback((id: PageHighlight['id']) => {
    reader.current?.hideControls()
    setActiveId(id)
  }, [])
  const renderOverlay = useCallback(
    (context: PageOverlayContext) => (
      <HighlightLayer
        context={context}
        highlights={highlights}
        activeId={activeId}
        onOpen={open}
      />
    ),
    [highlights, activeId, open],
  )
  const onPageTap = (point: PagePoint) => {
    const hit = highlightAt(highlights, point)
    if (hit) open(hit.id)
    else setActiveId(null)
    return hit !== null || active !== undefined
  }

  const onHighlight = () => {
    const created = take().map((draft) => ({ ...draft, id: nextId(), color }))
    if (created.length === 0) return // keep the selection, so that the user can try again
    setHighlights((old) => [...old, ...created])
    setActiveId(null)
    clear()
  }
  const onColor = (next: HighlightColor) => {
    saveLastColor(next)
    setColor(next)
    setHighlights((old) =>
      old.map((item) => (item.id === activeId ? { ...item, color: next } : item)),
    )
  }
  const onDelete = () => {
    setHighlights((old) => old.filter(({ id }) => id !== activeId))
    setActiveId(null)
  }

  // What the engine produced, for scripts that check it.
  const output = useMemo(() => JSON.stringify(highlights), [highlights])
  useEffect(() => {
    root.current?.setAttribute('data-highlights', output)
  }, [output])

  return (
    <div ref={root} className="h-full">
      <PdfReader ref={reader} {...props} renderPageOverlay={renderOverlay} onPageTap={onPageTap}>
        {selection ? (
          <SelectionBar selection={selection} color={color} onHighlight={onHighlight} />
        ) : (
          active && (
            <ReaderBar label="Highlight">
              <div className="grid gap-1 p-1.5">
                <p className="line-clamp-4 max-w-xs px-2 text-xs">“{active.quote}”</p>
                <div className="flex justify-center">
                  {HIGHLIGHT_COLORS.map(({ id, label }) => (
                    <Button
                      key={id}
                      variant="ghost"
                      size="icon"
                      aria-label={label}
                      aria-pressed={active.color === id}
                      className="rounded-full aria-pressed:bg-accent"
                      onClick={() => onColor(id)}
                    >
                      <span
                        className="size-6 rounded-full"
                        style={{ backgroundColor: `var(--highlight-${id})` }}
                      />
                    </Button>
                  ))}
                  <Button variant="ghost" size="icon" aria-label="Hapus" onClick={onDelete}>
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </div>
            </ReaderBar>
          )
        )}
      </PdfReader>
    </div>
  )
}

let lastId = 0
const nextId = () => ++lastId
