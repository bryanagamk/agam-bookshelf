import { ALargeSmall, Ellipsis, FileSearch, TableOfContents, Undo2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { BottomSheet } from '@/components/BottomSheet'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { DisplaySettings, type DisplaySettingsProps } from './DisplaySettings'
import { GoToPageDialog } from './GoToPageDialog'
import { PageScrubber } from './PageScrubber'
import { ReaderPlaceContext } from './reader-place'
import { ReaderAction } from './ReaderAction'

export interface ChromeProps {
  title?: string
  page: number
  pageCount: number
  onGoToPage: (page: number) => void
  /** Page to return to after a jump. */
  returnPage: number | null
  onReturn: () => void
  display: Omit<DisplaySettingsProps, 'touch'>
  hasOutline: boolean
  outlineOpen: boolean
  onToggleOutline: () => void
  start?: ReactNode
  end?: ReactNode
  actions?: ReactNode
  menuItems?: ReactNode
}

interface MobileChromeProps extends ChromeProps {
  visible: boolean
  /** Keyboard or screen reader focus arrived while hidden. */
  onShow: () => void
  chapterAt: (page: number) => string | null
  /** The user started looking for a page: chapter names are wanted. */
  onScrub: () => void
}

/** Floats over the page and never moves it: back, title and menu on top, moving around below. */
export function MobileChrome(props: MobileChromeProps) {
  const { page, pageCount, onGoToPage, visible } = props
  const [preview, setPreview] = useState<number | null>(null)
  const [goToOpen, setGoToOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)
  const shown = preview ?? page
  const chapter = props.chapterAt(shown)
  return (
    <div
      role="group"
      aria-label="Kontrol pembaca"
      className="agam-chrome"
      data-visible={visible}
      onFocus={(event) => {
        if (event.target.matches(':focus-visible')) props.onShow()
      }}
    >
      <ReaderPlaceContext value="floating">
        <div className="agam-chrome-top">
          {props.start}
          {props.title ? (
            <p className="agam-float agam-chrome-title">{props.title}</p>
          ) : (
            <span className="flex-1" />
          )}
          {props.end}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <ReaderAction icon={Ellipsis} label="Menu lainnya" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" collisionPadding={12} className="min-w-56">
              <DropdownMenuItem onSelect={() => setGoToOpen(true)}>
                <FileSearch aria-hidden="true" />
                Lompat ke halaman…
              </DropdownMenuItem>
              {props.menuItems}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ReaderPlaceContext>

      <ReaderPlaceContext value="dock">
        <div className="agam-chrome-bottom">
          {preview !== null ? (
            <div aria-hidden="true" className="agam-float agam-bubble">
              <strong>{preview}</strong>
              {chapter && <span>{chapter}</span>}
            </div>
          ) : (
            props.returnPage !== null && (
              <Button variant="ghost" className="agam-float px-4" onClick={props.onReturn}>
                <Undo2 aria-hidden="true" />
                Kembali ke hlm. {props.returnPage}
              </Button>
            )
          )}
          <div className="agam-float agam-dock">
            <PageScrubber
              page={page}
              pageCount={pageCount}
              preview={preview}
              onPreview={(next) => {
                if (next !== null) props.onScrub()
                setPreview(next)
              }}
              chapter={chapter}
              onGoToPage={onGoToPage}
            />
            <div className="flex items-center justify-between">
              <Button
                variant="ghost"
                className="-ml-2 px-2 tabular-nums dense:h-11 dense:px-2"
                aria-label={`Halaman ${page} dari ${pageCount}. Lompat ke halaman`}
                onClick={() => setGoToOpen(true)}
              >
                <span>
                  <strong className="font-bold">{shown}</strong>{' '}
                  <span className="text-muted-foreground">dari {pageCount}</span>
                </span>
              </Button>
              <div className="-mr-1.5 flex">
                {props.hasOutline && (
                  <ReaderAction
                    icon={TableOfContents}
                    label="Daftar isi"
                    aria-expanded={props.outlineOpen}
                    onClick={props.onToggleOutline}
                  />
                )}
                <ReaderAction
                  icon={ALargeSmall}
                  label="Tampilan"
                  aria-expanded={displayOpen}
                  onClick={() => setDisplayOpen(true)}
                />
                {props.actions}
              </div>
            </div>
          </div>
        </div>
      </ReaderPlaceContext>

      <GoToPageDialog
        open={goToOpen}
        page={page}
        pageCount={pageCount}
        onClose={() => setGoToOpen(false)}
        onGoToPage={onGoToPage}
      />
      {/* Like every sheet here: the page stays bright, the controls above it leave (reader.css). */}
      <BottomSheet
        open={displayOpen}
        onClose={() => setDisplayOpen(false)}
        title="Tampilan"
        overlay="clear"
      >
        <div className="px-5 pt-1 pb-6">
          <DisplaySettings touch {...props.display} />
        </div>
      </BottomSheet>
    </div>
  )
}
