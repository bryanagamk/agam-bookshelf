import { CircleHelp, CloudOff, Copy, Globe, LoaderCircle, Lock, NotebookPen, RotateCw, Trash2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { HighlightItem, PageNoteItem } from './data/types'
import { HIGHLIGHT_COLORS, type HighlightColor } from './engine'
import { Markdown } from './markdown/Markdown'
import { BarButton, ReaderBar } from './ReaderBar'

interface CardActions {
  onNote: () => void
  onCopy: () => void
  onPublic: (isPublic: boolean) => void
  onDelete: () => void
  onFocusLost: () => void
}

interface HighlightCardProps extends CardActions {
  highlight: HighlightItem
  onColor: (color: HighlightColor) => void
  onRetry: () => void
}

/** For the highlight that was tapped: its note, and everything that can be changed about it. */
export function HighlightCard({ highlight, onColor, onRetry, ...actions }: HighlightCardProps) {
  const { key, color, note, unsaved, restoring } = highlight
  useEffect(() => keepVisible(key), [key])
  return (
    <ReaderBar takeFocus label="Highlight" className="flex-col" onFocusLost={actions.onFocusLost}>
      {note && <NoteText body={note.body} />}
      {unsaved && (
        <p className="flex items-center gap-2 pt-1 pl-3 text-sm text-destructive">
          <CloudOff aria-hidden="true" className="size-4 shrink-0" />
          Belum tersimpan
          <Button variant="ghost" size="sm" className="rounded-full" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            Coba lagi
          </Button>
        </p>
      )}
      {restoring && (
        <p role="status" className="flex items-center gap-2 px-3 pt-2 text-sm text-muted-foreground">
          <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
          Mengembalikan…
        </p>
      )}
      <div className="flex max-w-full flex-wrap items-center justify-center">
        <div role="group" aria-label="Warna" className="flex">
          {HIGHLIGHT_COLORS.map(({ id, label }) => (
            <Button
              key={id}
              variant="ghost"
              size="icon"
              className="rounded-full dense:size-10"
              aria-label={label}
              aria-pressed={color === id}
              onClick={() => onColor(id)}
            >
              <span
                className={cn(
                  'size-6 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]',
                  color === id && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover',
                )}
                style={{ backgroundColor: `var(--highlight-${id})` }}
              />
            </Button>
          ))}
        </div>
        <span aria-hidden="true" className="mx-1 hidden h-8 w-px bg-border sm:block" />
        <Actions
          {...actions}
          isPublic={highlight.is_public}
          unsure={highlight.unsure}
          noteLabel="Catatan"
          publicWarning={
            <>
              Semua anggota yang membuka buku ini bisa melihat teks yang ditandai,{' '}
              {note ? 'catatannya' : 'catatan yang Anda tambahkan nanti'}, dan nama Anda.
            </>
          }
        />
      </div>
    </ReaderBar>
  )
}

export function PageNoteCard({ note, ...actions }: CardActions & { note: PageNoteItem }) {
  return (
    <ReaderBar
      takeFocus
      label={`Catatan halaman ${note.page}`}
      className="flex-col"
      onFocusLost={actions.onFocusLost}
    >
      <p aria-hidden="true" className="px-4 pt-2 text-xs text-muted-foreground">
        Catatan halaman {note.page}
      </p>
      <NoteText body={note.body} />
      <Actions
        {...actions}
        isPublic={note.is_public}
        unsure={note.unsure}
        noteLabel="Ubah"
        publicWarning="Semua anggota yang membuka buku ini bisa membaca catatan ini dan melihat nama Anda."
      />
    </ReaderBar>
  )
}

function NoteText({ body }: { body: string }) {
  return (
    <div
      // Can be scrolled, so the keyboard must be able to reach it.
      tabIndex={0}
      role="region"
      aria-label="Isi catatan"
      className="max-h-[min(14rem,35dvh)] w-full max-w-md overflow-y-auto overscroll-contain rounded-xl px-4 pt-2 pb-1 text-[0.9375rem]"
    >
      <Markdown source={body} />
    </div>
  )
}

interface ActionsProps extends Omit<CardActions, 'onFocusLost'> {
  isPublic: boolean
  unsure: boolean
  noteLabel: string
  publicWarning: ReactNode
}

function Actions(props: ActionsProps) {
  const { isPublic, unsure, onPublic } = props
  const [asking, setAsking] = useState(false)
  return (
    <div className="flex">
      <BarButton icon={NotebookPen} onClick={props.onNote}>
        {props.noteLabel}
      </BarButton>
      <BarButton icon={Copy} onClick={props.onCopy}>
        Salin
      </BarButton>
      {/* Shows how it is now; what a press leads to is asked first. */}
      <BarButton
        icon={unsure ? CircleHelp : isPublic ? Globe : Lock}
        className={cn(isPublic && 'text-primary')}
        onClick={() => (isPublic ? onPublic(false) : setAsking(true))}
      >
        {unsure ? 'Belum pasti' : isPublic ? 'Publik' : 'Privat'}
        <span className="sr-only">
          {unsure
            ? ', mungkin masih dilihat semua anggota. Jadikan privat'
            : isPublic
              ? ', dilihat semua anggota. Jadikan privat'
              : '. Jadikan publik'}
        </span>
      </BarButton>
      <BarButton icon={Trash2} className="text-destructive" onClick={props.onDelete}>
        Hapus
      </BarButton>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => onPublic(true)}
        title="Jadikan publik?"
        description={
          <>
            {props.publicWarning} Anda bisa menjadikannya privat lagi, tetapi yang sudah dibaca
            orang lain tidak bisa ditarik.
          </>
        }
        confirmLabel="Jadikan publik"
      />
    </div>
  )
}

const GAP = 16
/** The controls of phones lie over the pages. */
const TOOLBAR = 56

/** The card must not cover the highlight it is about. */
function keepVisible(key: string): void {
  const mark = document.querySelector<HTMLElement>(`[data-annotation="${key}"] [data-outline]`)
  const scroller = mark?.closest('.agam-scroller')
  const card = document.querySelector('[data-reader-bar]')
  if (!mark || !scroller || !card) return
  // `scrollIntoView` would also move everything around the pages.
  const { top, bottom } = mark.getBoundingClientRect()
  const below = bottom - (card.getBoundingClientRect().top - GAP)
  const above = top - (scroller.getBoundingClientRect().top + TOOLBAR + GAP)
  const distance = above < 0 ? above : Math.min(Math.max(0, below), above)
  if (distance === 0) return
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  scroller.scrollBy({ top: distance, behavior: reduced ? 'auto' : 'smooth' })
}
