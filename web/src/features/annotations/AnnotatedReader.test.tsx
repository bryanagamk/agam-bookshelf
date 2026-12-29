import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createRef } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { TooltipProvider } from '@/components/ui/tooltip'
import { startSession, type User } from '@/features/auth/current-user'
import type { PageOverlayContext, PdfReaderHandle, PdfReaderProps } from '@/features/reader'
import { server } from '@/mocks/node'
import { AnnotatedReader } from './AnnotatedReader'
import type { ReaderLink } from './reader-link'
import { fakeAnnotationApi } from './data/fakeApi'
import type { Highlight, PublicAnnotations } from './data/types'
import type { HighlightDraft, SelectionResult } from './engine'

const fake = vi.hoisted(() => ({
  goToPage: vi.fn(),
  focusDocument: vi.fn(),
  props: null as unknown,
  select: null as unknown as (selection: SelectionResult) => void,
  drafts: null as unknown,
  clear: vi.fn(),
  textLayerStatus: 'ready',
}))
vi.mock('@/features/reader/PdfReader', async () => {
  const { useImperativeHandle } = await import('react')
  return {
    PdfReader: (props: PdfReaderProps) => {
      fake.props = props
      useImperativeHandle(props.ref, () => ({
        goToPage: fake.goToPage,
        hideControls: () => {},
        focusDocument: fake.focusDocument,
      }))
      const page = {
        ...{ pageNumber: 1, textLayerStatus: fake.textLayerStatus, viewport: { rotation: 0 } },
        ...{ width: 600, height: 800 },
      } as PageOverlayContext
      return (
        <>
          {props.toolbarEnd}
          {props.actions}
          {props.renderPageOverlay?.(page)}
          {props.children}
        </>
      )
    },
  }
})
vi.mock('./engine/useTextSelection', async () => {
  const { useState } = await import('react')
  return {
    useTextSelection: () => {
      const [selection, setSelection] = useState<SelectionResult | null>(null)
      fake.select = setSelection as typeof fake.select
      const clear = () => {
        fake.clear()
        setSelection(null)
      }
      return { selection, take: () => fake.drafts, clear }
    },
  }
})

const BOOK = 7
const backend = fakeAnnotationApi(BOOK)
const words = (quote: string, page = 1): HighlightDraft => ({
  page,
  quote,
  rects: [[0.1, 0.2, 0.5, 0.02]],
})
const highlight = (id: number, page = 1): Highlight => ({
  ...words(`kutipan ${id}`, page),
  id,
  book_id: BOOK,
  color: 'yellow',
  is_public: false,
  note: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
})
const select = (drafts: HighlightDraft[]) =>
  act(() => {
    fake.drafts = drafts
    fake.select({ status: 'ready', drafts })
  })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const click = (name: string | RegExp) => userEvent.click(button(name))
const field = () => screen.getByLabelText<HTMLTextAreaElement>('Isi catatan')

function show(role: User['role'] = 'reader', link?: ReaderLink) {
  const client = createQueryClient()
  startSession(client, { id: 1, display_name: 'Uji', role } as User)
  const props = { userId: 1, bookId: BOOK, src: '/x', initialPage: 1, link }
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AnnotatedReader ref={createRef<PdfReaderHandle>()} {...props} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}
async function open(role?: User['role'], link?: ReaderLink) {
  const view = show(role, link)
  await waitFor(() => expect(button('Bookmark halaman ini')).toHaveProperty('disabled', false))
  return view
}
/** Opens the note field of the first highlight. */
async function writeNote() {
  await click(/^Highlight.*: kutipan 1/)
  await click('Catatan')
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  fake.drafts = []
  fake.textLayerStatus = 'ready'
  backend.reset()
  server.use(...backend.handlers)
})
afterEach(() => {
  onlineManager.setOnline(true)
  server.resetHandlers()
})
afterAll(() => server.close())

it.each([false, true])('says that a label of another device stays, above a sheet (open: %s)', async (isSheetOpen) => {
  const base = { book_id: BOOK, page: 5, created_at: '' }
  backend.data.bookmarks.push({ ...base, id: 1, label: 'lama' })
  render(<Toaster />)
  await open()
  const edit = () => click('Ubah label bookmark halaman 5')
  await click('Anotasi')
  await userEvent.click(screen.getByRole('tab', { name: 'Bookmark' }))
  act(() => onlineManager.setOnline(false))
  await edit()
  await userEvent.clear(screen.getByLabelText('Label'))
  await userEvent.type(screen.getByLabelText('Label'), 'ponsel')
  await click('Simpan')
  backend.data.bookmarks[0] = { ...base, id: 2, label: 'laptop' }
  if (isSheetOpen) await edit()
  act(() => onlineManager.setOnline(true))
  act(() => void window.dispatchEvent(new Event('online')))
  const message = await screen.findByText(/sudah berlabel “laptop”.*Label “ponsel” tidak dipakai/)
  expect(message.closest('[data-sonner-toast]') !== null).toBe(isSheetOpen)
})

describe('a link to an annotation', () => {
  const load = () => act(() => (fake.props as PdfReaderProps).onLoad?.({ page: 1, pageCount: 9 } as never))
  const card = () => screen.queryByRole('group', { name: /^(Highlight|Catatan halaman)/ })

  it('opens its card on its page, also when the annotations come later', async () => {
    backend.data.highlights.push(highlight(21, 5))
    show('reader', { page: 5, key: 'h21' })
    load()
    expect(fake.goToPage).toHaveBeenCalledWith(5, { offerReturn: true })
    await waitFor(() => expect(card()).toBeTruthy())
    // Only once: it stays closed afterwards.
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(card()).toBeNull())
  })

  it('opens a page note', async () => {
    const { id } = backend.addNote(null, 'soal halaman', 3)
    await open('reader', { page: 3, key: `n${id}` })
    load()
    await waitFor(() => expect(card()?.textContent).toContain('soal halaman'))
  })

  it('says when it is gone', async () => {
    await open('reader', { page: 3, key: 'h99' })
    load()
    await screen.findByText('Anotasi itu sudah dihapus.')
    expect(fake.goToPage).toHaveBeenCalledWith(3, { offerReturn: true })
  })
})

describe('selected text', () => {
  it('is announced, then marked with the last colour', async () => {
    await open()
    select([words('halo')])
    expect(screen.getByText(/Tombol Tandai ada di bawah layar/).getAttribute('role')).toBe('status')
    await click(/^Tandai/)
    expect(fake.clear).toHaveBeenCalledOnce()
    expect(button('Highlight: halo')).toBeTruthy()
    expect(screen.getByText('Teks ditandai.').getAttribute('role')).toBe('status')
    await waitFor(() => expect(backend.data.highlights).toMatchObject([{ color: 'yellow' }]))
  })

  it('stays selected when it could not be read', async () => {
    await open()
    select([words('halo')])
    fake.drafts = []
    await click(/^Tandai/)
    expect(fake.clear).not.toHaveBeenCalled()
    expect(button(/^Tandai/)).toBeTruthy()
    expect(backend.requests.filter((request) => request.startsWith('POST'))).toEqual([])
  })

  it('moves the focus to the new highlight', async () => {
    await open()
    select([words('halo')])
    act(() => button(/^Tandai/).focus())
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(button('Highlight: halo')))
  })

  it('waits for the annotations, and says when they fail', async () => {
    backend.failWhen(() => true, 400)
    show()
    select([words('halo')])
    await screen.findByText(/Anotasi gagal dimuat/)
    expect(screen.queryByRole('button', { name: /^Tandai/ })).toBeNull()
    backend.failWhen(null)
    await click('Coba lagi')
    expect(await screen.findByRole('button', { name: /^Tandai/ })).toBeTruthy()
  })
})

describe('a highlight', () => {
  beforeEach(() => void backend.data.highlights.push(highlight(1)))

  it('becomes public only after a warning, and private at once', async () => {
    await open()
    await click('Highlight: kutipan 1')
    await click(/^Privat/)
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toMatch(/Semua anggota.*nama Anda/)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    expect(backend.data.highlights[0].is_public).toBe(false)
    await click(/^Privat/)
    await click('Jadikan publik')
    await waitFor(() => expect(backend.data.highlights[0].is_public).toBe(true))
    await click(/^Publik/)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(backend.data.highlights[0].is_public).toBe(false))
  })

  it('says when it is not certain who can see it', async () => {
    await open()
    await click('Highlight: kutipan 1')
    backend.failWhen((request) => request.method === 'PATCH' || request.method === 'GET')
    await click(/^Privat/)
    await click('Jadikan publik')
    await waitFor(() => expect(button(/^Belum pasti/)).toBeTruthy())
    await click('Anotasi')
    const row = within(screen.getByRole('region', { name: 'Anotasi' })).getAllByRole('listitem')[0]
    expect(row.textContent).toContain('Belum pasti')
    expect(row.textContent).not.toContain('Publik')
    await userEvent.click(within(row).getByRole('button'))
    await click(/^Belum pasti/) // a press makes it private
    backend.failWhen(null)
    await waitFor(() => expect(button(/^(Privat|Belum pasti)/)).toBeTruthy())
  })

  it('can be brought back after deleting, and the focus is not lost', async () => {
    await open()
    await click('Highlight: kutipan 1')
    await click('Hapus')
    expect(screen.queryByRole('button', { name: 'Highlight: kutipan 1' })).toBeNull()
    expect(fake.focusDocument).toHaveBeenCalled()
    await waitFor(() => expect(backend.data.highlights).toEqual([]))
    await click('Urungkan')
    await waitFor(() => expect(backend.data.highlights).toMatchObject([{ quote: 'kutipan 1' }]))
  })

  it('can be opened by a tap and deleted on a page without text', async () => {
    fake.textLayerStatus = 'empty'
    await open()
    expect(button('Highlight: kutipan 1').querySelector('[data-overlay-blend]')).toBeTruthy()
    const point = { page: 1, x: 0.3, y: 0.21, width: 600, height: 800 }
    act(() => expect((fake.props as PdfReaderProps).onPageTap?.(point)).toBe(true))
    await click('Hapus')
    await waitFor(() => expect(backend.data.highlights).toEqual([]))
  })

  it('closes its menu with Escape', async () => {
    await open()
    await click('Highlight: kutipan 1')
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Highlight' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: 'Highlight' })).toBeNull()
  })
})

describe('a note', () => {
  beforeEach(() => void backend.data.highlights.push(highlight(1)))

  it('stays in the field when saving fails, and is there again after a reload', async () => {
    const view = await open()
    await writeNote()
    await userEvent.type(field(), 'penting')
    backend.failWhen((request) => request.method === 'POST')
    await click('Simpan')
    await screen.findByText(/Tidak dapat terhubung/)
    expect(field().value).toBe('penting')

    view.unmount()
    backend.failWhen(null)
    await open()
    await click('Anotasi')
    await click(/^penting/)
    expect(field().value).toBe('penting')
    await click('Simpan')
    await waitFor(() => expect(backend.data.highlights[0].note?.body).toBe('penting'))
    expect(await screen.findByText('Catatan disimpan.')).toBeTruthy()
    expect(JSON.stringify({ ...localStorage })).not.toContain('penting')
  })

  it('is kept as a draft when the sheet is closed', async () => {
    await open()
    await writeNote()
    await userEvent.type(field(), 'setengah')
    await userEvent.keyboard('{Escape}')
    await screen.findByText(/disimpan sebagai draf/)
    await click('Lanjutkan')
    expect(field().value).toBe('setengah')
    await click('Buang draf')
    expect(field().value).toBe('')
  })

  it('keeps the sheet open for what was typed while saving', async () => {
    await open()
    await click('Anotasi')
    await click(/Tulis catatan halaman 1/)
    await userEvent.type(field(), 'satu')
    const answer = backend.holdAnswers()
    await click('Simpan')
    await userEvent.type(field(), ' dua')
    await waitFor(() => expect(backend.data.page_notes).toHaveLength(1))
    answer()
    await screen.findByText(/Tersimpan, kecuali yang Anda ubah barusan/)
    expect(field().value).toBe('satu dua')
    await click('Simpan')
    await screen.findByText('Catatan disimpan.')
    expect(backend.data.page_notes).toMatchObject([{ body: 'satu dua' }])
    expect(JSON.stringify({ ...localStorage })).not.toContain('satu')
  })

  describe('says what became of it when it is erased while its highlight is being saved', () => {
    const SECRET = 'rahasia'
    async function erase() {
      await open()
      select([words('kutipan baru', 1)])
      const answer = backend.holdAnswers()
      await click('Catatan')
      await userEvent.type(field(), SECRET)
      await click('Simpan')
      await userEvent.clear(field())
      return answer
    }
    const texts = () => JSON.stringify([backend.data, { ...localStorage }])

    it('in the form', async () => {
      const answer = await erase()
      answer()
      expect((await screen.findByText(/^Tulisan yang Anda hapus/)).textContent).toBe(
        'Tulisan yang Anda hapus tidak disimpan.',
      )
      expect(screen.queryByText(/^(Tersimpan|Catatan disimpan)/)).toBeNull()
      expect(field().value).toBe('')
      expect(texts()).not.toContain(SECRET)
      await userEvent.type(field(), 'boleh')
      expect(screen.queryByText(/^Tulisan yang Anda hapus/)).toBeNull()
      await click('Simpan')
      await screen.findByText('Catatan disimpan.')
      expect(backend.data.highlights.at(-1)?.note?.body).toBe('boleh')
    })

    it('in the form, when something else was typed', async () => {
      const answer = await erase()
      await userEvent.type(field(), 'boleh')
      answer()
      await screen.findByText('Tulisan yang Anda hapus tidak disimpan. Tekan Simpan sekali lagi.')
      expect(field().value).toBe('boleh')
      expect(texts()).not.toContain(SECRET)
    })

    it.each([
      ['', false],
      ['boleh', false],
      ['', true],
    ])('when it was sent, and has to be taken back later (typed since: "%s", closed: %s)', async (typed, isClosed) => {
      backend.addNote(1, 'lama')
      server.use(http.get('*/api/auth/me', () => HttpResponse.json({ id: 1, display_name: 'Uji' })))
      await open()
      await writeNote()
      await userEvent.clear(field())
      await userEvent.type(field(), SECRET)
      const answer = backend.holdAnswers()
      await click('Simpan')
      await waitFor(() => expect(JSON.stringify(backend.data)).toContain(SECRET))
      act(() => void window.dispatchEvent(new Event('offline')))
      backend.failWhen(() => true)
      await userEvent.clear(field())
      if (typed) await userEvent.type(field(), typed)
      if (isClosed) await userEvent.keyboard('{Escape}')
      answer()
      expect((await screen.findByText(/^Tulisan yang Anda hapus/)).textContent).toBe(
        'Tulisan yang Anda hapus sempat terkirim. Tulisan itu ditarik kembali begitu tersambung.' +
          (typed && ' Tekan Simpan sekali lagi.'),
      )
      expect(JSON.stringify(backend.data)).toContain(SECRET)
      backend.failWhen(null)
      act(() => void window.dispatchEvent(new Event('online')))
      await waitFor(() => expect(backend.data.highlights[0].note?.body).toBe('lama'))
    })

    describe('when an earlier text was sent as well', () => {
      const ONCE_MORE = ' Tekan Simpan sekali lagi.'
      const WITHDRAWN =
        'Tulisan yang Anda hapus sempat terkirim. Tulisan itu ditarik kembali begitu tersambung.'
      const status = () => screen.queryAllByRole('status').map(({ textContent }) => textContent)
      const stored = () => backend.data.highlights[0].note?.body
      const type = async (text: string) => {
        await userEvent.clear(field())
        if (text) await userEvent.type(field(), text)
      }
      const reconnect = () => {
        act(() => void window.dispatchEvent(new Event('offline')))
        backend.failWhen(null)
        act(() => void window.dispatchEvent(new Event('online')))
      }
      beforeEach(() => {
        backend.data.highlights[0].is_public = true
        backend.addNote(1, 'lama')
        server.use(
          http.get('*/api/auth/me', () => HttpResponse.json({ id: 1, display_name: 'Uji' })),
        )
      })

      it('and is still being taken back', async () => {
        await open()
        await writeNote()
        await type('rahasia1')
        let answer = backend.holdAnswers()
        await click('Simpan')
        await waitFor(() => expect(stored()).toBe('rahasia1'))
        await type('rahasia2')
        // Taking it back starts with reading what is there.
        let read = () => {}
        const isRead = new Promise<void>((resolve) => (read = resolve))
        server.use(
          http.get(`*/api/books/${BOOK}/annotations`, async () => {
            await isRead
            return HttpResponse.json(backend.data)
          }),
        )
        answer()
        await screen.findByText(WITHDRAWN + ONCE_MORE)
        answer = backend.holdAnswers()
        await click('Simpan')
        await waitFor(() => expect(stored()).toBe('rahasia2'))
        await type('')
        answer()
        await screen.findByText(WITHDRAWN)
        read()
        await waitFor(() => expect(stored()).toBe('lama'))
        expect(status()).toContain(WITHDRAWN)
      })

      it('and saving this one fails', async () => {
        await open()
        await writeNote()
        await type('rahasia1')
        const answer = backend.holdAnswers()
        await click('Simpan')
        await waitFor(() => expect(stored()).toBe('rahasia1'))
        // The browser does not know that the connection is lost.
        backend.failWhen(() => true)
        await type('')
        answer()
        await screen.findByText(WITHDRAWN)
        await type('rahasia2')
        expect(status()).not.toContain(WITHDRAWN)
        await click('Simpan')
        await screen.findByText(/Tidak dapat terhubung/)
        await type('')
        expect(screen.queryByText(/Tidak dapat terhubung/)).toBeNull()
        const texts: unknown[] = []
        backend.onRequest = (_, body) => void texts.push(body)
        reconnect()
        await waitFor(() => expect(stored()).toBe('lama'))
        expect(JSON.stringify(texts)).not.toContain('rahasia')
      })

      it('and is to stay', async () => {
        await open()
        await writeNote()
        act(() => void window.dispatchEvent(new Event('offline')))
        await type('menunggu')
        await click('Simpan')
        await screen.findByText(/^Tersimpan di perangkat ini/)
        // It arrives, but its answer gets lost.
        let hasLeft = false
        backend.onRequest = (_, body) => void (hasLeft ||= body !== null)
        backend.loseAnswers(true)
        act(() => void window.dispatchEvent(new Event('online')))
        await waitFor(() => expect(stored()).toBe('menunggu'))
        expect(hasLeft).toBe(true)
        backend.loseAnswers(false)
        // What is there is read again, but the text still waits for its answer.
        let isRead = false
        backend.failWhen(({ method }) => {
          isRead ||= method === 'GET'
          return method !== 'GET'
        })
        act(() => void window.dispatchEvent(new Event('online')))
        await waitFor(() => expect(isRead).toBe(true))
        await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
        backend.failWhen(null)
        await click(/^Highlight.*: kutipan 1/)
        await click('Catatan')
        await type('rahasia')
        const answer = backend.holdAnswers()
        await click('Simpan')
        await waitFor(() => expect(stored()).toBe('rahasia'))
        await type('')
        answer()
        await screen.findByText(WITHDRAWN)
        await waitFor(() => expect(stored()).toBe('menunggu'))
      })
    })

    it.each([
      ['', /^Tulisan yang Anda hapus tidak disimpan\.$/],
      ['boleh', /disimpan sebagai draf/],
    ])('after the form was closed (typed since: "%s")', async (typed, message) => {
      const answer = await erase()
      if (typed) await userEvent.type(field(), typed)
      await userEvent.keyboard('{Escape}')
      answer()
      await screen.findByText(message)
      expect(screen.queryByText('Catatan disimpan.')).toBeNull()
      expect(texts()).not.toContain(SECRET)
      expect(backend.data.highlights.at(-1)?.note).toBeNull()
    })
  })

  /** The rule in `AnnotationStore.write`. */
  describe('is in the end what the form showed when it was closed', () => {
    const goOffline = () => act(() => void window.dispatchEvent(new Event('offline')))
    const goOnline = () => act(() => void window.dispatchEvent(new Event('online')))
    const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 60)))
    const type = async (text: string) => {
      await userEvent.clear(field())
      if (text) await userEvent.type(field(), text)
    }
    const flip = () => userEvent.click(screen.getByRole('switch', { name: 'Catatan publik' }))
    const said = () =>
      ['status', 'alert'].flatMap((role) => screen.queryAllByRole(role).map((item) => item.textContent)).join()
    beforeEach(() =>
      server.use(http.get('*/api/auth/me', () => HttpResponse.json({ id: 1, display_name: 'Uji' }))),
    )

    /** What the user does after pressing Simpan, and whether the text for which it was stays. */
    const WAYS = [
      ['a letter is typed and deleted', true],
      ['the switch is turned and turned back', true],
      ['more is typed, and thrown away after opening it again', true],
      ['it is erased', false],
      ['the text from before is typed', false],
    ] as const
    const FORMS = (['highlight', 'page'] as const).flatMap((kind) =>
      (['fails', 'is on its way'] as const).flatMap((saving) =>
        WAYS.filter(([how]) => kind === 'page' || !how.includes('switch')).map(([how, stays]) => ({
          ...{ kind, saving, how, stays },
        })),
      ),
    )
    it.each(FORMS)('note of a $kind, saving $saving, $how', async ({ kind, saving, how, stays }) => {
      const note = kind === 'page' ? backend.addNote(null, 'lama', 1, true) : backend.addNote(1, 'lama')
      if (kind === 'page') backend.data.highlights = []
      const write = async () => {
        if (kind === 'highlight') return writeNote()
        await userEvent.click(await screen.findByRole('button', { name: /catatan halaman$/i }))
        await click('Ubah')
      }
      await open()
      await write()
      goOffline()
      backend.failWhen(() => true)
      await type('menunggu')
      if (kind === 'page') await flip()
      await click('Simpan')
      await screen.findByText(/^Tersimpan di perangkat ini/)
      goOnline() // but the server cannot be reached
      await pause()
      await write()
      await type('penting')
      let answer = () => {}
      if (saving === 'is on its way') {
        backend.failWhen(null)
        answer = backend.holdAnswers()
      }
      await click('Simpan')
      if (saving === 'fails') await screen.findByText(/Tidak dapat terhubung/)
      else await waitFor(() => expect(note.body).toBe('penting'))

      if (how.startsWith('a letter')) await userEvent.type(field(), 'x{Backspace}')
      if (how.startsWith('the switch')) {
        await flip()
        await flip()
      }
      if (how.startsWith('more')) {
        await userEvent.type(field(), ' abc')
        await userEvent.keyboard('{Escape}')
        answer()
        await screen.findByText(/disimpan sebagai draf/)
        await click('Lanjutkan')
        expect(field().value).toBe('penting abc')
        await click('Buang draf')
      }
      if (how === 'it is erased') await type('')
      if (how.startsWith('the text from')) await type('menunggu')
      if (stays) expect(field().value).toBe('penting')
      if (kind === 'page') expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
      answer()
      await pause()
      if (stays) expect(said()).not.toContain('Tulisan yang Anda hapus')
      else if (saving === 'is on its way') expect(said()).toContain('ditarik kembali')
      else expect(said()).not.toContain('disimpan.')
      if (screen.queryByLabelText('Isi catatan')) await userEvent.keyboard('{Escape}')
      backend.failWhen(null)
      goOffline()
      await pause()
      goOnline()
      await waitFor(() => expect(localStorage.getItem('agam.reader.notes.1.7')).toBeNull())
      expect(note.body).toBe(stays ? 'penting' : 'menunggu')
      if (kind === 'page') expect(note.is_public).toBe(false)
    })

    const openNote = async (kind: 'highlight' | 'page') => {
      const note = kind === 'page' ? backend.addNote(null, 'lama', 1, true) : backend.addNote(1, 'lama')
      if (kind === 'page') backend.data.highlights = []
      const write = async () => {
        if (kind === 'highlight') return writeNote()
        await userEvent.click(await screen.findByRole('button', { name: /catatan halaman$/i }))
        await click('Ubah')
      }
      await open()
      await write()
      return note
    }

    it.each(['highlight', 'page'] as const)('after "Buang draf" when saving has failed twice: %s', async (kind) => {
      const note = await openNote(kind)
      backend.failWhen(() => true) // but the browser does not know that
      await type('salah')
      await click('Simpan')
      await screen.findByText(/Tidak dapat terhubung/)
      await type('')
      await type('kedua')
      await userEvent.keyboard('{Escape}')
      await screen.findByText(/disimpan sebagai draf/)
      await click('Lanjutkan')
      expect(field().value).toBe('kedua')
      await click('Simpan')
      await screen.findByText(/Tidak dapat terhubung/)
      await click('Buang draf')
      expect(field().value).toBe('lama')
      await userEvent.keyboard('{Escape}')
      const texts: unknown[] = []
      backend.onRequest = (_, body) => void texts.push(body)
      backend.failWhen(null)
      goOffline()
      goOnline()
      await waitFor(() => expect(localStorage.getItem('agam.reader.notes.1.7')).toBeNull())
      expect(note).toMatchObject({ body: 'lama', is_public: kind === 'page' })
      expect(JSON.stringify(texts)).not.toMatch(/salah|kedua/)
    })

    it.each(['highlight', 'page'] as const)('with a draft of what was typed while Simpan had to wait: %s', async (kind) => {
      const note = await openNote(kind)
      backend.failWhen(({ method }) => method !== 'GET')
      await type('salah')
      await click('Simpan')
      await screen.findByText(/Tidak dapat terhubung/)
      backend.failWhen(null)
      // Taking it back takes long, and fails.
      let fail = () => {}
      const hangs = new Promise<void>((resolve) => (fail = resolve))
      let count = 0
      server.use(
        http.patch('*/api/notes/*', async () => {
          if (count++ > 0) return undefined
          await hangs
          return HttpResponse.error()
        }),
      )
      await type('')
      await waitFor(() => expect(count).toBe(1))
      await type('benar')
      await click('Simpan')
      await userEvent.type(field(), ' sekali')
      expect(count).toBe(1)
      // Nor can it be read what the server has now, so that taking it back still waits.
      backend.failWhen(({ method }) => method === 'GET')
      fail()
      await waitFor(() => expect(note.body).toBe('benar'))
      await pause()
      expect(field().value).toBe('benar sekali')
      await userEvent.keyboard('{Escape}')
      await screen.findByText(/disimpan sebagai draf/)
      await click('Lanjutkan')
      expect(field().value).toBe('benar sekali')
      expect(note.body).toBe('benar')
    })
  })

  it('is not called a draft when it could not be stored', async () => {
    await open()
    await writeNote()
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    await userEvent.type(field(), 'setengah')
    await userEvent.keyboard('{Escape}')
    await screen.findByText(/hilang bila halaman ini ditutup/)
    await click('Lanjutkan')
    expect(field().value).toBe('setengah')
    full.mockRestore()
  })

  it('can be merged with one from another device', async () => {
    await open()
    await writeNote()
    await userEvent.type(field(), 'di sini')
    backend.addNote(1, 'di sana')
    await click('Simpan')
    await userEvent.click(await screen.findByRole('button', { name: 'Gabungkan keduanya' }))
    expect(field().value).toBe('di sana\n\ndi sini')
    await click('Simpan')
    await waitFor(() => expect(backend.data.highlights[0].note?.body).toBe('di sana\n\ndi sini'))
  })

  it('is offered to the page when its highlight was deleted elsewhere', async () => {
    await open()
    await writeNote()
    await userEvent.type(field(), 'yatim')
    backend.data.highlights = []
    await click('Simpan')
    await userEvent.click(await screen.findByRole('button', { name: /^Simpan sebagai/ }))
    await waitFor(() =>
      expect(backend.data.page_notes).toMatchObject([{ body: 'yatim', page: 1, is_public: false }]),
    )
  })

  it('about a page is private unless the switch says otherwise', async () => {
    await open()
    await click('Anotasi')
    await click(/Tulis catatan halaman 1/)
    expect(screen.getByText('Hanya Anda yang bisa membacanya.')).toBeTruthy()
    await userEvent.type(field(), 'peta')
    await userEvent.click(screen.getByRole('switch', { name: 'Catatan publik' }))
    expect(screen.getByText(/Semua anggota.*nama Anda/)).toBeTruthy()
    await userEvent.type(field(), '{Control>}{Enter}{/Control}')
    await waitFor(() => expect(backend.data.page_notes).toMatchObject([{ is_public: true }]))
  })
})

describe('bookmarks and the panel', () => {
  it('toggles the bookmark of the page that is being read', async () => {
    await open()
    act(() => (fake.props as PdfReaderProps).onPageChange?.(5, 20))
    await click('Bookmark halaman ini')
    expect(button('Bookmark halaman ini').getAttribute('aria-pressed')).toBe('true')
    await click('Beri label')
    await userEvent.type(screen.getByLabelText('Label'), 'Peta{Enter}')
    await waitFor(() => expect(backend.data.bookmarks).toMatchObject([{ page: 5, label: 'Peta' }]))
    await click('Bookmark halaman ini')
    await waitFor(() => expect(backend.data.bookmarks).toEqual([]))
  })

  it('lists a thousand in reading order and jumps to one', async () => {
    for (let id = 1000; id > 0; id--) backend.data.highlights.push(highlight(id, id))
    backend.addNote(null, '# Judul\n<b>x</b>', 500)
    await open()
    await click('Anotasi')
    const rows = within(screen.getByRole('tabpanel')).getAllByRole('listitem')
    expect(rows).toHaveLength(1001)
    expect(rows[0].textContent).toContain('kutipan 1')
    expect(rows[499].textContent).toContain('Judul <b>x</b>')
    expect(rows[1000].textContent).toContain('kutipan 1000')
    await userEvent.click(within(rows[998]).getByRole('button'))
    expect(fake.goToPage).toHaveBeenCalledWith(998, expect.objectContaining({ offerReturn: true }))
    expect(screen.getByRole('group', { name: 'Highlight' })).toBeTruthy()
  }, 20_000)
})

describe('what others made public', () => {
  const by = (id: number, display_name: string) => ({ owner: { id, display_name }, is_public: true })
  const others = (): PublicAnnotations => ({
    book_id: BOOK,
    highlights: [
      { ...highlight(11), ...by(2, 'Budi'), quote: 'kalimat', note: null },
      { ...highlight(12), ...by(3, 'Citra'), quote: 'kalimat', note: null },
    ],
    page_notes: [
      {
        ...by(2, 'Budi'),
        ...{ id: 21, book_id: BOOK, highlight_id: null, page: 1, body: 'soal **peta**' },
        ...{ created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
      },
    ],
  })
  const toggle = async () => {
    await click('Anotasi')
    await userEvent.click(screen.getByRole('tab', { name: 'Publik' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Tampilkan anotasi publik' }))
  }
  const marks = () => screen.queryAllByRole('button', { name: /^Highlight dari/ })
  const loads = () => backend.requests.filter((request) => request.endsWith('/public')).length
  beforeEach(() => void (backend.others = others()))

  it('is not even loaded until asked for, and the choice is remembered', async () => {
    const view = await open()
    expect(loads()).toBe(0)
    await toggle()
    await waitFor(() => expect(marks()).toHaveLength(2))
    view.unmount()
    await open()
    await waitFor(() => expect(marks()).toHaveLength(2))
  })

  it('leaves the choice of other users alone', async () => {
    localStorage.setItem('agam.reader.public-annotations.2', 'on')
    await open()
    expect(loads()).toBe(0)
  })

  it('disappears at once, and what was withdrawn does not come back', async () => {
    await open()
    await toggle()
    await waitFor(() => expect(marks()).toHaveLength(2))
    const layer = screen.getByRole('switch', { name: 'Tampilkan anotasi publik' })
    await userEvent.click(layer)
    expect(marks()).toEqual([])
    backend.others.highlights.pop()
    await userEvent.click(layer)
    expect(marks().length).toBeLessThan(2) // not even for a moment
    await waitFor(() => expect(marks()).toHaveLength(1))
  })

  it('can only be read, one after the other where several people marked the same', async () => {
    backend.data.highlights.push({ ...highlight(1), quote: 'kalimat' })
    await open()
    await toggle()
    await userEvent.click(await screen.findByRole('button', { name: 'Highlight dari Budi: kalimat' }))
    const card = screen.getByRole('group', { name: 'Highlight dari Budi' })
    expect(card.textContent).toContain('1 dari 3')
    expect(within(card).queryByRole('button', { name: /Hapus|Catatan|Privat|Publik|Kuning/ })).toBeNull()
    expect(within(card).getByRole('button', { name: 'Salin' })).toBeTruthy()
    await click('Anotasi berikutnya di sini')
    expect(screen.getByRole('group', { name: 'Highlight dari Citra' }).textContent).toContain('2 dari 3')
    await click('Anotasi berikutnya di sini')
    expect(screen.getByRole('group', { name: 'Highlight' }).textContent).toContain('Highlight Anda')
    expect(button('Kuning')).toBeTruthy()
  })

  it('opens the notes about a page, with their owner', async () => {
    backend.addNote(null, 'catatan saya')
    await open()
    await toggle()
    await userEvent.click(await screen.findByRole('button', { name: '2 catatan halaman' }))
    expect(screen.getByRole('group', { name: 'Catatan halaman 1' }).textContent).toContain('saya')
    await click('Anotasi berikutnya di sini')
    const card = screen.getByRole('group', { name: 'Catatan halaman 1 dari Budi' })
    expect(card.querySelector('strong')?.textContent).toBe('peta')
  })

  it('is deleted by an admin only after a question, which stays open when that fails', async () => {
    await open('admin')
    await toggle()
    await userEvent.click(await screen.findByRole('button', { name: 'Highlight dari Budi: kalimat' }))
    await click('Hapus')
    const dialog = screen.getByRole('alertdialog')
    expect(dialog.textContent).toMatch(/juga dari akun Budi. Tidak bisa diurungkan/)
    expect(backend.others.highlights).toHaveLength(2)
    backend.failWhen((request) => request.method === 'DELETE')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }))
    await within(dialog).findByText(/Tidak dapat terhubung/)
    backend.failWhen(null)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(backend.others.highlights.map(({ id }) => id)).toEqual([12]))
    await waitFor(() => expect(marks()).toHaveLength(1))
    expect(await screen.findByText('Highlight publik dihapus.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Urungkan' })).toBeNull()
  })

  it('is gone as well when its owner withdrew it before the admin deleted it', async () => {
    await open('admin')
    await toggle()
    await userEvent.click(await screen.findByRole('button', { name: 'Highlight dari Budi: kalimat' }))
    await click('Hapus')
    backend.others.highlights.shift()
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(marks()).toHaveLength(1))
    expect(await screen.findByText('Sudah tidak publik lagi.')).toBeTruthy()
  })

  it('can no longer be deleted by somebody who stopped being an admin', async () => {
    await open('admin')
    await toggle()
    await userEvent.click(await screen.findByRole('button', { name: 'Highlight dari Budi: kalimat' }))
    await click('Hapus')
    backend.failWhen((request) => request.method === 'DELETE', 403)
    server.use(
      http.get('*/api/auth/me', () =>
        HttpResponse.json({ id: 1, display_name: 'Uji', role: 'reader' }),
      ),
    )
    const dialog = screen.getByRole('alertdialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hapus' }))
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).not.toBe(''))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Batal' }))
    const card = screen.getByRole('group', { name: 'Highlight dari Budi' })
    await waitFor(() => expect(within(card).queryByRole('button', { name: 'Hapus' })).toBeNull())
  })

  it('has nothing on the page that would cover letters', async () => {
    await open()
    await toggle()
    await waitFor(() => expect(marks()).toHaveLength(2))
    for (const mark of marks()) expect(mark.textContent).toBe('')
  })

  it('says so when it cannot be loaded', async () => {
    backend.failWhen((request) => request.url.endsWith('/public'), 400)
    await open()
    await toggle()
    await screen.findByText(/Anotasi publik gagal dimuat/)
    backend.failWhen(null)
    await click('Coba lagi')
    await waitFor(() => expect(marks()).toHaveLength(2))
  })
})
