import { ChevronLeft, ChevronRight, Minus, Plus, SlidersHorizontal, TableOfContents } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { clampPage, MAX_ZOOM, MIN_ZOOM, stepZoom, type Zoom } from './layout'
import { READER_THEMES, type ReaderPreferences, type ReaderTheme } from './preferences'

const THEME_LABEL: Record<ReaderTheme, string> = { light: 'Terang', sepia: 'Sepia', dark: 'Gelap' }

interface ReaderToolbarProps {
  page: number
  pageCount: number
  /** Zoom factor of the current page on screen, also while a fit mode is active. */
  effectiveZoom: number
  preferences: ReaderPreferences
  onPreferencesChange: (change: Partial<ReaderPreferences>) => void
  onGoToPage: (page: number) => void
  /** Moves focus from the page field to the document. */
  onFocusDocument: () => void
  hasOutline: boolean
  outlineOpen: boolean
  onToggleOutline: () => void
  outlineButtonRef: Ref<HTMLButtonElement>
  start?: ReactNode
  end?: ReactNode
}

export function ReaderToolbar({
  page,
  pageCount,
  effectiveZoom,
  preferences,
  onPreferencesChange,
  onGoToPage,
  onFocusDocument,
  hasOutline,
  outlineOpen,
  onToggleOutline,
  outlineButtonRef,
  start,
  end,
}: ReaderToolbarProps) {
  const setZoom = (zoom: Zoom) => onPreferencesChange({ zoom })
  return (
    <div role="group" aria-label="Kontrol pembaca" className="agam-toolbar">
      <div className="agam-toolbar-group">
        {start}
        {hasOutline && (
          <button
            type="button"
            ref={outlineButtonRef}
            className="agam-button"
            aria-label="Daftar isi"
            title="Daftar isi"
            aria-expanded={outlineOpen}
            onClick={onToggleOutline}
          >
            <TableOfContents size={20} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="agam-toolbar-group">
        <button
          type="button"
          className="agam-button"
          aria-label="Halaman sebelumnya"
          title="Halaman sebelumnya (←)"
          disabled={page <= 1}
          onClick={() => onGoToPage(page - 1)}
        >
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
        <PageInput
          page={page}
          pageCount={pageCount}
          onGoToPage={onGoToPage}
          onFocusDocument={onFocusDocument}
        />
        <button
          type="button"
          className="agam-button"
          aria-label="Halaman berikutnya"
          title="Halaman berikutnya (→)"
          disabled={page >= pageCount}
          onClick={() => onGoToPage(page + 1)}
        >
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </div>

      <div className="agam-toolbar-group">
        <button
          type="button"
          className="agam-button"
          aria-label="Perkecil"
          title="Perkecil (-)"
          disabled={effectiveZoom <= MIN_ZOOM}
          onClick={() => setZoom(stepZoom(effectiveZoom, -1))}
        >
          <Minus size={20} aria-hidden="true" />
        </button>
        <output className="agam-zoom-value" aria-label="Tingkat zoom">
          {Math.round(effectiveZoom * 100)}%
        </output>
        <button
          type="button"
          className="agam-button"
          aria-label="Perbesar"
          title="Perbesar (+)"
          disabled={effectiveZoom >= MAX_ZOOM}
          onClick={() => setZoom(stepZoom(effectiveZoom, 1))}
        >
          <Plus size={20} aria-hidden="true" />
        </button>
        <DisplayMenu preferences={preferences} onPreferencesChange={onPreferencesChange} />
        {end}
      </div>
    </div>
  )
}

const isPageNumber = (text: string) => /^\d+$/.test(text.trim())

function PageInput(
  props: Pick<ReaderToolbarProps, 'page' | 'pageCount' | 'onGoToPage' | 'onFocusDocument'>,
) {
  /** What the user is typing; null while the field just mirrors the current page. */
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    setDraft(null)
    if (draft === null || !isPageNumber(draft)) return
    const page = clampPage(Number(draft), props.pageCount)
    if (page !== props.page) props.onGoToPage(page)
  }
  return (
    <form
      className="agam-page-input"
      onSubmit={(event) => {
        event.preventDefault()
        // Nothing valid to go to: stay, so the number can be corrected.
        if (draft !== null && !isPageNumber(draft)) return
        // Leaving the field commits it, and the arrow keys then turn pages again.
        props.onFocusDocument()
      }}
    >
      <input
        type="text"
        inputMode="numeric"
        enterKeyHint="go"
        autoComplete="off"
        aria-label={`Lompat ke halaman, dari ${props.pageCount}`}
        value={draft ?? props.page}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setDraft(null)
        }}
      />
      <span aria-hidden="true">/ {props.pageCount}</span>
    </form>
  )
}

function DisplayMenu(props: Pick<ReaderToolbarProps, 'preferences' | 'onPreferencesChange'>) {
  const { preferences, onPreferencesChange } = props
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  return (
    <div
      ref={root}
      className="agam-menu"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        setOpen(false)
        button.current?.focus()
      }}
    >
      <button
        ref={button}
        type="button"
        className="agam-button"
        aria-label="Tampilan"
        title="Tampilan"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal size={20} aria-hidden="true" />
      </button>
      {open && (
        <div id={id} className="agam-menu-panel">
          <fieldset>
            <legend>Ukuran halaman</legend>
            <Choice
              name={`${id}-zoom`}
              label="Pas lebar"
              checked={preferences.zoom === 'fit-width'}
              onSelect={() => onPreferencesChange({ zoom: 'fit-width' })}
            />
            <Choice
              name={`${id}-zoom`}
              label="Pas halaman"
              checked={preferences.zoom === 'fit-page'}
              onSelect={() => onPreferencesChange({ zoom: 'fit-page' })}
            />
            <Choice
              name={`${id}-zoom`}
              label="100%"
              checked={preferences.zoom === 1}
              onSelect={() => onPreferencesChange({ zoom: 1 })}
            />
          </fieldset>
          <fieldset>
            <legend>Tema</legend>
            {READER_THEMES.map((theme) => (
              <Choice
                key={theme}
                name={`${id}-theme`}
                label={THEME_LABEL[theme]}
                checked={preferences.theme === theme}
                onSelect={() => onPreferencesChange({ theme })}
              />
            ))}
          </fieldset>
        </div>
      )}
    </div>
  )
}

function Choice(props: { name: string; label: string; checked: boolean; onSelect: () => void }) {
  return (
    <label className="agam-choice">
      <input type="radio" name={props.name} checked={props.checked} onChange={props.onSelect} />
      {props.label}
    </label>
  )
}
