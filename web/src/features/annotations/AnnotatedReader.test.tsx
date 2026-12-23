import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { startSession, type User } from '@/features/auth/current-user'
import type { PageOverlayContext, PdfReaderHandle, PdfReaderProps } from '@/features/reader'
import { server } from '@/mocks/node'
import { AnnotatedReader } from './AnnotatedReader'
import { fakeAnnotationApi } from './data/fakeApi'
import type { Highlight } from './data/types'
import type { HighlightDraft, SelectionResult } from './engine'

const fake = vi.hoisted(() => ({
  goToPage: vi.fn(),
  focusDocument: vi.fn(),
  props: null as unknown,
  select: null as unknown as (selection: SelectionResult) => void,
  drafts: null as unknown,
  clear: vi.fn(),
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
        ...{ pageNumber: 1, textLayerStatus: 'ready', viewport: { rotation: 0 } },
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

function show() {
  const client = createQueryClient()
  startSession(client, { id: 1, display_name: 'Uji' } as User)
  const props = { userId: 1, bookId: BOOK, src: '/x', initialPage: 1 }
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <AnnotatedReader ref={createRef<PdfReaderHandle>()} {...props} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}
async function open() {
  const view = show()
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
  backend.reset()
  server.use(...backend.handlers)
})
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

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
