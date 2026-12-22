import {
  ALargeSmall,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Maximize2,
  Minimize2,
  TableOfContents,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DisplaySettings } from './DisplaySettings'
import { clampPage, MAX_ZOOM } from './layout'
import type { ChromeProps } from './MobileChrome'
import { ReaderAction } from './ReaderAction'

interface DesktopBarProps extends ChromeProps {
  /** Zoom factor of the current page on screen, also while a fit mode is active. */
  effectiveZoom: number
  /** Zooming out ends here. */
  smallestZoom: number
  onStepZoom: (direction: 1 | -1) => void
  /** Hides the bar until the pointer or the focus comes to the top edge. */
  focusMode: boolean
  onToggleFocusMode: () => void
  /** Moves focus from the page field to the document. */
  onFocusDocument: () => void
}

export function DesktopBar(props: DesktopBarProps) {
  const { page, pageCount, onGoToPage, effectiveZoom, focusMode } = props
  return (
    <div className="agam-bar-area" data-focus-mode={focusMode}>
      <div role="group" aria-label="Kontrol pembaca" className="agam-bar">
        <div className="agam-bar-side">
          {props.start}
          {props.hasOutline && (
            <ReaderAction
              icon={TableOfContents}
              label="Daftar isi"
              aria-expanded={props.outlineOpen}
              onClick={props.onToggleOutline}
            />
          )}
          {props.title && <p className="ml-2 truncate font-semibold">{props.title}</p>}
        </div>

        <div role="group" aria-label="Navigasi halaman" className="flex items-center gap-0.5">
          <ReaderAction
            icon={ChevronLeft}
            label="Halaman sebelumnya"
            shortcut="←"
            disabled={page <= 1}
            onClick={() => onGoToPage(page - 1)}
          />
          <PageInput
            page={page}
            pageCount={pageCount}
            onGoToPage={onGoToPage}
            onFocusDocument={props.onFocusDocument}
          />
          <ReaderAction
            icon={ChevronRight}
            label="Halaman berikutnya"
            shortcut="→"
            disabled={page >= pageCount}
            onClick={() => onGoToPage(page + 1)}
          />
        </div>

        <div className="agam-bar-side justify-end">
          <div role="group" aria-label="Zoom" className="flex items-center">
            <ReaderAction
              icon={ZoomOut}
              label="Perkecil"
              shortcut="−"
              disabled={effectiveZoom <= props.smallestZoom}
              onClick={() => props.onStepZoom(-1)}
            />
            <output aria-label="Tingkat zoom" className="w-11 text-center text-xs tabular-nums">
              {Math.round(effectiveZoom * 100)}%
            </output>
            <ReaderAction
              icon={ZoomIn}
              label="Perbesar"
              shortcut="+"
              disabled={effectiveZoom >= MAX_ZOOM}
              onClick={() => props.onStepZoom(1)}
            />
          </div>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="aria-expanded:bg-accent"
                aria-label="Tampilan"
              >
                <ALargeSmall aria-hidden="true" className="size-5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" collisionPadding={8} aria-label="Tampilan" className="w-88">
              <DisplaySettings touch={false} {...props.display} />
            </PopoverContent>
          </Popover>
          {props.end}
          {props.actions}
          <ReaderAction
            icon={focusMode ? Minimize2 : Maximize2}
            label={focusMode ? 'Keluar dari mode fokus' : 'Mode fokus'}
            shortcut="F"
            onClick={props.onToggleFocusMode}
          />
          {props.menuItems && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Menu lainnya">
                  <Ellipsis aria-hidden="true" className="size-5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={8} className="min-w-52">
                {props.menuItems}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {props.returnPage !== null && (
        <Button
          variant="ghost"
          size="sm"
          className="agam-float agam-return"
          onClick={props.onReturn}
        >
          <Undo2 aria-hidden="true" />
          Kembali ke hlm. {props.returnPage}
        </Button>
      )}
    </div>
  )
}

const isPageNumber = (text: string) => /^\d+$/.test(text.trim())

function PageInput(
  props: Pick<DesktopBarProps, 'page' | 'pageCount' | 'onGoToPage' | 'onFocusDocument'>,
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
      className="flex items-center gap-1.5 whitespace-nowrap tabular-nums"
      onSubmit={(event) => {
        event.preventDefault()
        // Nothing valid to go to: stay, so the number can be corrected.
        if (draft !== null && !isPageNumber(draft)) return
        // Leaving the field commits it, and the arrow keys then turn pages again.
        props.onFocusDocument()
      }}
    >
      <Input
        type="text"
        inputMode="numeric"
        enterKeyHint="go"
        autoComplete="off"
        className="w-13 px-1 text-center dense:h-8 dense:w-12"
        aria-label={`Lompat ke halaman, dari ${props.pageCount}`}
        value={draft ?? props.page}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setDraft(null)
        }}
      />
      <span aria-hidden="true" className="text-muted-foreground">
        dari {props.pageCount}
      </span>
    </form>
  )
}
