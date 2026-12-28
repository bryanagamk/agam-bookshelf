import { Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { ApiError, errorMessage } from '@/api/errors'
import { BottomSheet } from '@/components/BottomSheet'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { KEPT, MAX_NOTE_LENGTH as MAX_LENGTH, type AnnotationStore } from './data/store'
import type { HighlightItem, Notice, NoteTarget, PageNoteItem } from './data/types'
import { useKeyboardInset } from './useKeyboardInset'

/** The text was thrown away while it was being saved. */
const NOT_SAVED = {
  dropped: 'Tulisan yang Anda hapus tidak disimpan.',
  withdrawn: 'Tulisan yang Anda hapus sempat terkirim. Tulisan itu ditarik kembali begitu tersambung.',
}

/** What the note that is being written belongs to. */
export interface NoteSubject {
  target: NoteTarget
  page: number
  quote?: string
}

interface NoteSheetProps {
  store: AnnotationStore
  /** Null when closed. */
  subject: NoteSubject | null
  /** What there is now; it may change or go away while the user is typing. */
  highlight?: HighlightItem
  pageNote?: PageNoteItem
  onClose: () => void
  /** Opens the sheet again, for a note that was closed unfinished. */
  onResume: (subject: NoteSubject) => void
  onNotice: (notice: Notice) => void
}

/** Writing a note, on phones above the keyboard. */
export function NoteSheet({ subject, onClose, ...rest }: NoteSheetProps) {
  useKeyboardInset(subject !== null)
  return (
    <BottomSheet
      open={subject !== null}
      onClose={onClose}
      title={subject?.target.kind === 'highlight' ? 'Catatan' : `Catatan halaman ${subject?.page}`}
      overlay="clear"
      className="bottom-(--keyboard-inset,0px) max-h-[min(85dvh,calc(var(--visible-height,100dvh)-0.5rem))]"
    >
      {subject && (
        <NoteForm
          key={JSON.stringify(subject.target)}
          {...rest}
          subject={subject}
          onClose={onClose}
        />
      )}
    </BottomSheet>
  )
}

function NoteForm(props: NoteSheetProps & { subject: NoteSubject }) {
  const { store, subject, highlight, pageNote, onClose, onResume, onNotice } = props
  const { target, page, quote } = subject
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const existing = highlight?.note?.body ?? pageNote?.body
  const wasPublic = pageNote?.is_public ?? false
  const [draft] = useState(() => store.draftOf(target))
  const [body, setBody] = useState(draft?.body ?? existing ?? '')
  const [isPublic, setPublic] = useState(draft?.is_public ?? wasPublic)
  const [restored, setRestored] = useState(draft !== undefined && draft.body !== existing)
  /** What another device did to the highlight meanwhile. */
  const [conflict, setConflict] = useState<'duplicate' | 'gone' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  /** What became of saving, when that is not simply what the form shows. */
  const [outcome, setOutcome] = useState<string | null>(null)
  /** For after the form is gone. */
  const state = useRef({ saving: false, closed: false, body, isPublic })
  useEffect(() => {
    Object.assign(state.current, { body, isPublic })
  })

  const length = [...body].length
  const isEmpty = body.trim() === ''
  const resume = { label: 'Lanjutkan', run: () => onResume(subject) }

  const remember = (nextBody: string, nextPublic: boolean) => {
    const shown = { body: existing ?? '', is_public: wasPublic }
    store.write({ target, body: nextBody, is_public: nextPublic, page, quote }, shown)
  }
  const change = (next: string) => {
    setBody(next)
    setError(null)
    setOutcome(null)
    remember(next, isPublic)
  }

  /** Closing never throws text away; this says where it is. */
  const tellDraft = () =>
    onNotice(
      store.drafts.isPersistent
        ? {
            tone: 'info',
            text: 'Catatan disimpan sebagai draf di perangkat ini.',
            action: resume,
          }
        : {
            tone: 'error',
            text: 'Catatan belum tersimpan, dan hilang bila halaman ini ditutup.',
            action: resume,
          },
    )
  useEffect(() => {
    const current = state.current
    current.closed = false
    return () => {
      current.closed = true
      store.close(target)
      if (!current.saving && store.hasTyped(target)) tellDraft()
    }
    // Only when the form goes away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const setBusy = (busy: boolean) => {
    state.current.saving = busy
    setSaving(busy)
  }
  const save = async () => {
    if (saving || isEmpty || length > MAX_LENGTH) return
    setBusy(true)
    setError(null)
    remember(body, isPublic)
    try {
      const result = await store.saveNote(
        conflict === 'gone' ? store.asPageNote(target, page) : target,
        body,
        isPublic,
      )
      const now = state.current
      if (now.closed && store.hasTyped(target)) return tellDraft()
      if (!now.closed && (result === 'dropped' || result === 'withdrawn')) {
        setBusy(false)
        const text = NOT_SAVED[result]
        setOutcome(store.hasTyped(target) ? `${text} Tekan Simpan sekali lagi.` : text)
        return
      }
      if (!now.closed && (now.body !== body || now.isPublic !== isPublic)) {
        setBusy(false)
        setOutcome('Tersimpan, kecuali yang Anda ubah barusan. Tekan Simpan sekali lagi.')
        return
      }
      const text = { saved: 'Catatan disimpan.', kept: KEPT, ...NOT_SAVED }[result]
      onNotice({ tone: 'info', text })
      if (!now.closed) onClose()
    } catch (cause) {
      setBusy(false)
      const { status, code } = cause instanceof ApiError ? cause : { status: 0, code: '' }
      if (status === 401) return // on the way to the login page; the draft is kept
      if (state.current.closed) {
        const text = `Catatan belum tersimpan. ${errorMessage(cause)}`
        onNotice({ tone: 'error', text, action: resume })
      } else if (code === 'duplicate') setConflict('duplicate')
      else if (status === 404) setConflict('gone')
      else setError(explain(cause))
    }
  }

  const belongsToPage = target.kind !== 'highlight' || conflict === 'gone'
  return (
    <form
      className="flex min-h-0 flex-col gap-3 px-5 pb-5"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {quote && (
        <blockquote
          className="line-clamp-2 shrink-0 border-l-3 pl-3 text-muted-foreground"
          style={{ borderColor: `var(--highlight-${highlight?.color ?? 'yellow'})` }}
        >
          {quote}
        </blockquote>
      )}
      {restored && (
        <div className="flex shrink-0 items-center justify-between gap-2 text-sm">
          <p>Draf yang belum tersimpan dibuka kembali.</p>
          <Button
            variant="ghost"
            size="sm"
            className="rounded-full"
            onClick={() => {
              setRestored(false)
              const old = store.waitingText(target) ?? { body: existing ?? '', is_public: wasPublic }
              setPublic(old.is_public)
              setBody(old.body)
              remember(old.body, old.is_public)
              field.current?.focus()
            }}
          >
            Buang draf
          </Button>
        </div>
      )}
      {conflict === 'duplicate' && existing !== undefined && (
        <div role="alert" className="grid shrink-0 gap-1 rounded-xl bg-secondary p-3 text-sm">
          <p className="font-medium">Highlight ini sudah diberi catatan di perangkat lain:</p>
          <p className="line-clamp-3 whitespace-pre-wrap">{existing}</p>
          <Button
            variant="ghost"
            size="sm"
            className="-ml-3 justify-self-start rounded-full text-primary"
            onClick={() => {
              change(`${existing}\n\n${body}`)
              setConflict(null)
              field.current?.focus()
            }}
          >
            Gabungkan keduanya
          </Button>
        </div>
      )}
      {conflict === 'gone' && (
        <p role="alert" className="shrink-0 rounded-xl bg-secondary p-3 text-sm">
          Highlight ini sudah dihapus di perangkat lain. Tulisan Anda masih bisa disimpan sebagai
          catatan halaman {page}.
        </p>
      )}
      <Textarea
        ref={field}
        data-autofocus
        aria-label="Isi catatan"
        aria-describedby={`${id}-hint ${id}-error`}
        aria-invalid={error !== null || length > MAX_LENGTH || undefined}
        placeholder="Tulis catatan…"
        className="min-h-20 shrink resize-none overflow-y-auto overscroll-contain"
        value={body}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
          event.preventDefault()
          void save()
        }}
      />
      <p
        id={`${id}-hint`}
        className={`shrink-0 text-xs ${length > MAX_LENGTH ? 'text-destructive' : 'text-muted-foreground'}`}
      >
        {length > MAX_LENGTH * 0.9
          ? `${length.toLocaleString('id')} dari ${MAX_LENGTH.toLocaleString('id')} karakter`
          : 'Untuk huruf tebal, apit dengan **dua bintang**.'}
      </p>
      {belongsToPage ? (
        <label className="flex shrink-0 cursor-pointer items-center justify-between gap-4 py-1 text-sm">
          <span>
            <span className="block font-medium">{isPublic ? 'Publik' : 'Privat'}</span>
            <span className="text-muted-foreground">
              {isPublic
                ? 'Semua anggota yang membuka buku ini bisa membacanya, dengan nama Anda.'
                : 'Hanya Anda yang bisa membacanya.'}
            </span>
          </span>
          <Switch
            aria-label="Catatan publik"
            checked={isPublic}
            onCheckedChange={(next) => {
              setPublic(next)
              remember(body, next)
            }}
          />
        </label>
      ) : (
        highlight?.is_public && (
          <p className="shrink-0 text-sm">
            Highlight ini publik, jadi catatannya juga dilihat semua anggota.
          </p>
        )
      )}
      <p id={`${id}-error`} role="alert" className="shrink-0 text-sm text-destructive empty:hidden">
        {error}
      </p>
      <p role="status" className="shrink-0 text-sm empty:hidden">
        {outcome}
      </p>
      <div className="flex shrink-0 gap-2">
        {existing !== undefined && conflict === null && (
          <Button
            variant="ghost"
            className="rounded-full text-destructive"
            disabled={saving}
            onClick={() => {
              store.dropDraft(target)
              if (target.kind === 'highlight') store.removeHighlightNote(target.key)
              else if (target.kind === 'note') store.removePageNote(target.id)
              else store.removeWaitingNote(target)
              onClose()
            }}
          >
            <Trash2 aria-hidden="true" />
            Hapus
          </Button>
        )}
        <Button
          type="submit"
          className="flex-1 rounded-full"
          loading={saving}
          disabled={isEmpty || length > MAX_LENGTH}
        >
          {conflict === 'gone'
            ? 'Simpan sebagai catatan halaman'
            : conflict === 'duplicate'
              ? 'Ganti dengan tulisan saya'
              : 'Simpan'}
        </Button>
      </div>
    </form>
  )
}

/** The server says per field what is wrong, for example with a link. */
function explain(cause: unknown): string {
  const fields = cause instanceof ApiError ? cause.details?.fields : undefined
  const problem = (fields as { body?: unknown } | undefined)?.body
  if (typeof problem !== 'string') return errorMessage(cause)
  return `${problem[0].toUpperCase()}${problem.slice(1)}.`
}
