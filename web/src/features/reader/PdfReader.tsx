import { useCallback, useEffect, useEffectEvent, useState, type ReactNode, type Ref } from 'react'
import { LoaderCircle } from 'lucide-react'
import { TextField } from '@/components/TextField'
import { Button } from '@/components/ui/button'
import { PortalContainerProvider } from '@/components/ui/portal-container'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useOnline } from '@/lib/use-online'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { DocumentView, type PdfReaderHandle } from './DocumentView'
import { clampPage, type PagePoint, type Size } from './layout'
import type { RenderPageOverlay } from './PageView'
import { READER_ERROR_TEXT, toReaderError, type ReaderError } from './pdf/errors'
import { loadPdfjs, type PdfjsModule } from './pdf/pdfjs'
import { openPdf, type LocalFile } from './pdf/source'
import {
  loadPreferences,
  savePreferences,
  type ReaderPreferences,
  type ReaderTheme,
} from './preferences'
import { ReaderPlaceContext, useIsCompactReader } from './reader-place'
import { useAppTheme } from './useAppTheme'
import './reader.css'

export interface PdfReaderProps {
  /** Shown at the top; long titles are cut off. */
  title?: string
  /** URL of the PDF. A same-origin URL that redirects to a presigned GET works, with Range. */
  src: string
  /** The file at `src` when it is on this device. Only read when a document is opened. */
  local?: LocalFile | null
  /** 1-based page to open; clamped to the document. Only read when a document is opened. */
  initialPage?: number
  /** Called when the reader moves to another page, not for the page it opened on. */
  onPageChange?: (page: number, pageCount: number) => void
  /** Called with the pages that are in view (`shownPages`) whenever others are; none when it closes. */
  onPagesShown?: (pages: readonly number[]) => void
  /** Called when the user scrolls, not when the reader does it. */
  onUserScroll?: () => void
  /** Called once per opened document with the page it opened on. */
  onLoad?: (info: { page: number; pageCount: number }) => void
  /**
   * Called when the document cannot be opened, and when the session ends while it is open; the
   * reader shows its own message as well.
   */
  onError?: (error: ReaderError) => void
  /**
   * Overlay slot, drawn above the text layer of every mounted page. The slot itself ignores the
   * pointer so text stays selectable. Children can opt in with `pointer-events: auto`, but then they
   * block selecting the text underneath. The slot is its own stacking context, so `mix-blend-mode`
   * on a child does not blend with the page canvas. Mark a child with `data-overlay-blend` to
   * multiply the whole slot with the page (Light and Sepia); in Dark, use translucent colours.
   * Keep the function stable (`useCallback`): a new one re-renders every overlay.
   */
  renderPageOverlay?: RenderPageOverlay
  /**
   * A single tap or click on a page that did not select text. Return true when it was meant for
   * something drawn on the page; the reader then leaves its controls alone.
   */
  onPageTap?: (point: PagePoint) => boolean
  /** Extra controls at both ends of the top of the reader. Build them with `ReaderAction`. */
  toolbarStart?: ReactNode
  toolbarEnd?: ReactNode
  /** Extra `ReaderAction`s next to "Daftar isi" and "Tampilan". */
  actions?: ReactNode
  /** Extra `DropdownMenuItem`s for the "…" menu. */
  menuItems?: ReactNode
  /** Panels (`ReaderPanel`) and floating menus, placed next to and over the pages. */
  children?: ReactNode
  ref?: Ref<PdfReaderHandle>
}

/** Continuous, virtualized PDF reader. Fills its parent, which must have a definite height. */
export function PdfReader({ src, initialPage = 1, ...rest }: PdfReaderProps) {
  const [preferences, setPreferences] = useState(loadPreferences)
  const [portal, setPortal] = useState<HTMLElement | null>(null)
  const appTheme = useAppTheme()
  const theme = preferences.theme === 'auto' ? appTheme : preferences.theme
  /** Bumped to reopen the same `src`; `page` is where the user was. */
  const [reopened, setReopened] = useState({
    src,
    count: 0,
    page: initialPage,
  })
  const attempt = reopened.src === src ? reopened : { src, count: 0, page: initialPage }

  const onPreferencesChange = useCallback(
    (change: Partial<ReaderPreferences>) => {
      const next = { ...preferences, ...change }
      setPreferences(next)
      savePreferences(next)
    },
    [preferences],
  )
  const onReload = useCallback(
    (page: number) => {
      setReopened((old) => ({
        src,
        count: (old.src === src ? old.count : 0) + 1,
        page,
      }))
    },
    [src],
  )

  return (
    <div className="agam-reader" data-reader-theme={theme}>
      <PortalContainerProvider value={portal}>
        <TooltipProvider delayDuration={500}>
          <DocumentSession
            key={`${attempt.count}:${src}`}
            {...rest}
            src={src}
            initialPage={attempt.count === 0 ? initialPage : attempt.page}
            preferences={preferences}
            theme={theme}
            onPreferencesChange={onPreferencesChange}
            onReload={onReload}
          />
        </TooltipProvider>
      </PortalContainerProvider>
      {/* Menus and sheets go here, so they take the reader's theme. */}
      <div ref={setPortal} />
    </div>
  )
}

type SessionState =
  | { status: 'loading'; percent: number | null }
  | {
      status: 'password'
      incorrect: boolean
      submit: (password: string) => void
    }
  | { status: 'error'; error: ReaderError }
  | {
      status: 'ready'
      pdfjs: PdfjsModule
      doc: PDFDocumentProxy
      page: number
      size: Size
    }

interface DocumentSessionProps extends Omit<PdfReaderProps, 'initialPage'> {
  initialPage: number
  preferences: ReaderPreferences
  theme: ReaderTheme
  onPreferencesChange: (change: Partial<ReaderPreferences>) => void
  onReload: (page: number) => void
}

/** One opened document. Keyed by `src`, so all document state resets when the source changes. */
function DocumentSession(props: DocumentSessionProps) {
  const { src, local: given, onLoad, onError, ...view } = props
  const [initialPage] = useState(props.initialPage)
  const [local] = useState(given)
  const [state, setState] = useState<SessionState>({
    status: 'loading',
    percent: null,
  })
  const [incomplete, setIncomplete] = useState(false)
  const compact = useIsCompactReader()
  const reportMissingPart = useEffectEvent((cause: unknown) => {
    setIncomplete(true)
    const error = toReaderError(cause)
    if (error.status === 401) onError?.(error)
  })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let task: PDFDocumentLoadingTask | null = null
    let opened = false
    const close = () => {
      // Aborts requests and terminates the worker, also when the document is still loading.
      controller.abort()
      task?.destroy().catch(() => {})
    }
    const fail = (cause: unknown) => {
      if (signal.aborted) return
      close()
      setState({ status: 'error', error: toReaderError(cause) })
    }
    const open = async () => {
      const pdfjs = await loadPdfjs()
      if (signal.aborted) return
      task = await openPdf(pdfjs, src, {
        signal,
        local,
        onProgress: (percent) => {
          if (!signal.aborted) setState({ status: 'loading', percent })
        },
        // pdf.js never settles when data is missing, so report it here.
        onRangeError: (cause) => (opened ? reportMissingPart(cause) : fail(cause)),
        onRangesRecovered: () => setIncomplete(false),
      })
      if (signal.aborted) return close()
      task.onPassword = (updatePassword: (password: string) => void, reason: number) => {
        if (signal.aborted) return
        setState({
          status: 'password',
          incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
          submit: (password) => {
            setState({ status: 'loading', percent: null })
            updatePassword(password)
          },
        })
      }
      const doc = await task.promise
      const page = clampPage(initialPage, doc.numPages)
      const { width, height } = (await doc.getPage(page)).getViewport({
        scale: 1,
      })
      if (signal.aborted) return
      opened = true
      setState({ status: 'ready', pdfjs, doc, page, size: { width, height } })
    }
    open().catch(fail)
    return close
  }, [src, local, initialPage])

  useEffect(() => {
    if (state.status === 'ready') onLoad?.({ page: state.page, pageCount: state.doc.numPages })
    if (state.status === 'error') onError?.(state.error)
    // Report each outcome once; a new callback identity is not a new outcome.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])

  if (state.status === 'ready') {
    return (
      <DocumentView
        {...view}
        pdfjs={state.pdfjs}
        doc={state.doc}
        defaultSize={state.size}
        initialPage={state.page}
        incomplete={incomplete}
      />
    )
  }
  return (
    <div className="agam-document">
      {/* The caller's controls (such as a way back) stay available without a document. */}
      {props.toolbarStart && (
        <ReaderPlaceContext value={compact ? 'floating' : 'bar'}>
          <div className={compact ? 'agam-chrome-top' : 'agam-bar'}>
            <div className="agam-bar-side">
              {props.toolbarStart}
              {!compact && props.title && (
                <p className="ml-2 truncate font-semibold">{props.title}</p>
              )}
            </div>
          </div>
        </ReaderPlaceContext>
      )}
      {state.status === 'loading' && <LoadingMessage percent={state.percent} />}
      {state.status === 'password' && (
        <PasswordForm incorrect={state.incorrect} onSubmit={state.submit} />
      )}
      {state.status === 'error' && (
        <ErrorMessage error={state.error} onRetry={() => props.onReload(initialPage)} />
      )}
    </div>
  )
}

function LoadingMessage({ percent }: { percent: number | null }) {
  return (
    <div className="agam-message" role="status">
      <LoaderCircle aria-hidden="true" className="size-8 text-primary motion-safe:animate-spin" />
      <p>Memuat PDF…{percent !== null && ` ${Math.round(percent)}%`}</p>
    </div>
  )
}

function ErrorMessage({ error, onRetry }: { error: ReaderError; onRetry: () => void }) {
  const isOnline = useOnline()
  const isOffline = !isOnline && error.code === 'network'
  const retry = useEffectEvent(onRetry)
  useEffect(() => {
    if (!isOffline) return
    const onOnline = () => retry()
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [isOffline])
  const { title, description } = isOffline
    ? {
        title: 'Butuh internet',
        description: 'Anda sedang offline. Buku ini dimuat sendiri begitu tersambung lagi.',
      }
    : READER_ERROR_TEXT[error.code]
  return (
    <div className="agam-message" role="alert">
      <h2>{title}</h2>
      <p>{description}</p>
      {!isOffline && <Button onClick={onRetry}>Coba lagi</Button>}
    </div>
  )
}

function PasswordForm(props: { incorrect: boolean; onSubmit: (password: string) => void }) {
  const [password, setPassword] = useState('')
  return (
    <form
      className="agam-message"
      onSubmit={(event) => {
        event.preventDefault()
        if (password) props.onSubmit(password)
      }}
    >
      <h2>PDF ini dilindungi kata sandi</h2>
      <TextField
        label="Kata sandi PDF"
        type="password"
        autoComplete="off"
        autoFocus
        value={password}
        error={props.incorrect ? 'Kata sandi salah. Coba lagi.' : undefined}
        onChange={(event) => setPassword(event.target.value)}
      />
      <Button type="submit" disabled={!password}>
        Buka
      </Button>
    </form>
  )
}
