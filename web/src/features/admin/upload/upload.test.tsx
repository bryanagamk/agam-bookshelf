import { QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { Toaster } from '@/components/Toaster'
import { toast } from '@/components/toast'
import { currentUserQuery, type User } from '@/features/auth/current-user'
import { openedFrom } from '@/lib/came-from-app'
import { guardLogout, mayLogOut } from '@/lib/logout-guard'
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { Component as UploadPage } from '../UploadPage'
import { closeQueue } from './open-queue'

vi.mock('./cover', () => ({ readFirstPage: async () => ({ cover: null, text: '' }) }))
vi.mock('./put', () => ({ put: async () => {} }))

type Json = Record<string, unknown>
const examples = mockOperations.find((op) => op.operationId === 'completeUpload')!.responses[0]!
  .examples as Record<string, Json>
const pdf = (name: string) => new File(['%PDF-'], name, { type: 'application/pdf' })
const failure = (status: number, code: string) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}` } }, { status })

/** Jawaban `completeUpload` per nama berkas. */
let answers: Record<string, () => Response | Promise<Response>>

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  answers = {}
  server.use(
    http.post('*/api/uploads', async ({ request }) => {
      const { filename } = (await request.json()) as { filename: string }
      const target = { url: 'https://storage.test/x', method: 'PUT', headers: {}, expires_at: '' }
      return HttpResponse.json(
        { upload_id: filename, pdf: target, cover: null, expires_at: '' },
        { status: 201 },
      )
    }),
    http.post('*/api/uploads/:id/complete', ({ params }) => {
      const answer = answers[String(params.id)]
      return answer ? answer() : HttpResponse.json(examples.created)
    }),
  )
})
afterEach(() => {
  closeQueue()
  toast.dismiss()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(id = 1) {
  const client = createQueryClient()
  const user = (userId: number) =>
    client.setQueryData(currentUserQuery.queryKey, { id: userId, role: 'admin' } as User)
  user(id)
  const router = createMemoryRouter(
    [
      {
        path: '/admin/upload',
        element: (
          <main id="main" tabIndex={-1}>
            <UploadPage />
          </main>
        ),
      },
      { path: '*', element: <h1>Halaman lain</h1> },
    ],
    { initialEntries: ['/admin/upload'] },
  )
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return { router, client, user, ...view }
}
const choose = (...files: File[]) => userEvent.upload(screen.getByLabelText('Pilih PDF'), files)
const list = () => screen.findByRole('list', { name: 'Daftar unggahan' })

it('shows the result of every file, with links to the books', async () => {
  answers['dua.pdf'] = () => HttpResponse.json(examples.skippedDuplicate)
  answers['tiga.pdf'] = () => failure(422, 'password_protected')
  open()
  await choose(pdf('satu.pdf'), pdf('dua.pdf'), pdf('tiga.pdf'))
  const rows = within(await list())
  const added = await rows.findByRole('link', { name: /Sang Pemimpi.*Ditambahkan/ })
  expect(added.getAttribute('href')).toBe('/books/6')
  const duplicate = await rows.findByRole('link', { name: /Clean Architecture.*Sudah ada/ })
  expect(duplicate.getAttribute('href')).toBe('/books/1')
  expect(await rows.findByText(/Dilindungi kata sandi/)).toBeTruthy()
  expect(rows.queryByRole('button', { name: /Coba lagi/ })).toBeNull()
  expect(screen.getByRole('heading', { name: '1 buku ditambahkan' })).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe(
    '1 buku ditambahkan · 1 buku sudah ada · 1 gagal',
  )

  await userEvent.click(screen.getByRole('button', { name: 'Bersihkan daftar' }))
  expect(screen.getByRole('button', { name: 'Pilih PDF' })).toBeTruthy()
})

it('tells the page of a book where it was opened from', async () => {
  const { router } = open()
  await choose(pdf('satu.pdf'))
  await userEvent.click(await screen.findByRole('link', { name: /Ditambahkan/ }))
  expect(router.state.location.state).toEqual(openedFrom('/admin/upload'))
})

/** Jawaban `completeUpload` yang baru datang setelah `finish()`. */
function held(name: string) {
  let finish = () => {}
  const waiting = new Promise<void>((resolve) => (finish = resolve))
  answers[name] = () => waiting.then(() => HttpResponse.json(examples.created))
  return () => finish()
}
const refuse = () => failure(400, 'bad_request')

it('asks who may see the books before they are uploaded', async () => {
  const sent: Json[] = []
  server.use(
    http.post('*/api/uploads', async ({ request }) => {
      sent.push((await request.clone().json()) as Json)
      return undefined
    }),
  )
  const answer = (name: string, is_private: boolean, more: Json = {}) => {
    const book = { ...(examples.created!.book as Json), title: name, is_private }
    answers[`${name}.pdf`] = () => HttpResponse.json({ ...examples.created, ...more, book })
  }
  answer('satu', false)
  answer('dua', true)
  answer('tiga', false, { status: 'skipped_duplicate' })
  const { unmount } = open()
  const everybody = () => screen.getByRole<HTMLInputElement>('radio', { name: /Semua pembaca/ })
  const only = () => screen.getByRole<HTMLInputElement>('radio', { name: /Hanya saya dan admin/ })
  expect(everybody().checked).toBe(true)
  await choose(pdf('satu.pdf'))
  await userEvent.click(only())
  await choose(pdf('dua.pdf'), pdf('tiga.pdf'))
  const rows = within(await list())
  const link = (name: RegExp) => rows.findByRole('link', { name })
  expect((await link(/satu/)).textContent).not.toContain('Privat')
  expect((await link(/dua/)).textContent).toContain('Privat')
  // Sudah ada sejak dulu, untuk semua orang.
  expect((await link(/tiga/)).textContent).toContain('terlihat oleh semua pembaca')
  expect(sent.map(({ filename, is_private }) => [filename, is_private])).toEqual([
    ['satu.pdf', false],
    ['dua.pdf', true],
    ['tiga.pdf', true],
  ])
  // Kembali ke halaman ini: sisa berkasnya tidak diam-diam terunggah untuk semua orang.
  unmount()
  open()
  expect(only().checked).toBe(true)
})

it('says where the info of a book came from', async () => {
  answers['b.pdf'] = () => HttpResponse.json({ ...examples.created, info_source: null })
  open()
  await userEvent.upload(screen.getByLabelText(/PDF/), [pdf('a.pdf'), pdf('b.pdf')])
  await waitFor(() => expect(screen.getAllByText(/^Ditambahkan/)).toHaveLength(2))
  expect(screen.getAllByText(/info dari/).map((row) => row.textContent)).toEqual([
    'Ditambahkan · info dari Google Books',
  ])
})

it('keeps the keyboard focus in the row that is tried again', async () => {
  answers['satu.pdf'] = refuse
  open()
  await choose(pdf('satu.pdf'))
  const retry = await screen.findByRole('button', { name: /Coba lagi/ })
  const row = retry.closest('li')!
  const finish = held('satu.pdf')
  retry.focus()
  await userEvent.keyboard('{Enter}')
  // Selagi diproses tidak ada tombol sama sekali di barisnya.
  await screen.findByText('Memproses buku dan mencari infonya…')
  expect(document.activeElement).toBe(row)
  finish()
  await screen.findByRole('link', { name: /Ditambahkan/ })
  expect(document.activeElement).toBe(row)
})

it('keeps the keyboard focus after trying all again and after clearing the list', async () => {
  answers['satu.pdf'] = answers['dua.pdf'] = refuse
  open()
  await choose(pdf('satu.pdf'), pdf('dua.pdf'))
  const all = await screen.findByRole('button', { name: 'Coba lagi 2 yang gagal' })
  const finish = [held('satu.pdf'), held('dua.pdf')]
  all.focus()
  await userEvent.keyboard('{Enter}')
  await screen.findByText('Memproses buku dan mencari infonya…')
  expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Ringkasan' }))
  finish.forEach((done) => done())
  ;(await screen.findByRole('button', { name: 'Bersihkan daftar' })).focus()
  await userEvent.keyboard('{Enter}')
  expect(document.activeElement).toBe(screen.getByRole('main'))
})

it('puts failed files on top of a long list', async () => {
  const files = Array.from({ length: 12 }, (_, index) => pdf(`buku ${index}.pdf`))
  answers['buku 7.pdf'] = refuse
  open()
  await choose(...files)
  await screen.findByRole('button', { name: 'Bersihkan daftar' })
  expect(within(await list()).getAllByRole('listitem')[0]!.textContent).toContain('buku 7')
  expect(screen.getByRole('heading', { name: '11 buku ditambahkan' })).toBeTruthy()

  // Dicoba lagi: barisnya tetap di tempat, selama prosesnya maupun sesudahnya.
  const first = () => within(screen.getByRole('list', { name: 'Daftar unggahan' })).getAllByRole('listitem')[0]!
  const finish = held('buku 7.pdf')
  await userEvent.click(screen.getByRole('button', { name: /Coba lagi/ }))
  await screen.findByText('Memproses buku dan mencari infonya…')
  expect(first().textContent).toContain('buku 7')
  finish()
  await screen.findByRole('heading', { name: '12 buku ditambahkan' })
  expect(first().textContent).toContain('buku 7.pdf')
})

it('announces a pause, and progress only now and then', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setInterval', 'clearInterval'] })
  try {
    const finish = held('dua.pdf')
    open()
    const status = () => screen.getByRole('status').textContent
    await choose(pdf('satu.pdf'), pdf('dua.pdf'))
    await screen.findByRole('link', { name: /Ditambahkan/ })
    expect(status()).toBe('')
    act(() => void vi.advanceTimersByTime(20_000))
    expect(status()).toBe('1 dari 2 selesai · 1 buku ditambahkan')
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => void window.dispatchEvent(new Event('offline')))
    expect(status()).toMatch(/^Tidak ada koneksi/)
    vi.restoreAllMocks()
    act(() => void window.dispatchEvent(new Event('online')))
    finish()
    await waitFor(() => expect(status()).toBe('2 buku ditambahkan'))
  } finally {
    vi.useRealTimers()
  }
})

it('explains on another page why the uploads stopped, without naming a page they cannot open', async () => {
  let refuseNow = () => {}
  const waiting = new Promise<void>((resolve) => (refuseNow = resolve))
  answers['satu.pdf'] = () => waiting.then(() => failure(403, 'forbidden'))
  const { router } = open()
  await choose(pdf('satu.pdf'), pdf('dua.pdf'))
  await screen.findByText('Memproses buku dan mencari infonya…')
  await act(() => router.navigate('/'))
  refuseNow()
  expect(
    (await screen.findAllByText('Tidak diunggah: akun Anda tidak lagi boleh mengunggah.')).length,
  ).toBeGreaterThan(0)
  expect(screen.queryByText(/Lihat di halaman/)).toBeNull()
})

it('says the same when the changed role is noticed first', async () => {
  held('satu.pdf')
  const { router, client } = open()
  await choose(pdf('satu.pdf'))
  await screen.findByText('Memproses buku dan mencari infonya…')
  await act(() => router.navigate('/'))
  act(() => void client.setQueryData(currentUserQuery.queryKey, { id: 1, role: 'reader' } as User))
  expect((await screen.findAllByText(/tidak lagi boleh mengunggah/)).length).toBeGreaterThan(0)
})

it('drops the queue when the server says that the user is no admin any more', async () => {
  answers['satu.pdf'] = () => failure(403, 'forbidden')
  const asked = vi.fn()
  server.use(
    http.get('*/api/auth/me', () => {
      asked()
      return HttpResponse.json({ id: 1, role: 'reader', display_name: 'Budi' })
    }),
  )
  const { client, unmount } = open()
  // Di aplikasi, `RequireUser` yang memakai query ini.
  const stop = new QueryObserver(client, { ...currentUserQuery, enabled: true }).subscribe(() => {})
  await choose(pdf('satu.pdf'))
  await screen.findByText(/tidak lagi boleh mengunggah/)
  await waitFor(() => expect(client.getQueryData(currentUserQuery.queryKey)?.role).toBe('reader'))
  expect(asked).toHaveBeenCalled()
  stop()
  unmount()
  open()
  expect(screen.getByRole('button', { name: 'Pilih PDF' })).toBeTruthy()
})

it('goes on while another page is open, warns before closing the tab, and reports the result', async () => {
  let finish = () => {}
  answers['satu.pdf'] = () =>
    new Promise((resolve) => {
      finish = () => resolve(HttpResponse.json(examples.created))
    })
  const closing = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  const { router } = open()
  expect(closing()).toBe(false)
  await choose(pdf('satu.pdf'))
  await screen.findByText('Memproses buku dan mencari infonya…')
  expect(closing()).toBe(true)
  await act(() => router.navigate('/'))
  await waitFor(() => {
    finish()
    expect(screen.getByText('Unggahan selesai: 1 buku ditambahkan.')).toBeTruthy()
  })
  expect(closing()).toBe(false)
  await act(() => router.navigate('/admin/upload'))
  expect(within(await list()).getByRole('link', { name: /Ditambahkan/ })).toBeTruthy()
})

it('never shows the list of one admin to another', async () => {
  const first = open(1)
  await choose(pdf('rahasia.pdf'))
  await screen.findByRole('link', { name: /Ditambahkan/ })
  act(() => void first.user(2))
  first.unmount()
  open(2)
  expect(screen.getByRole('button', { name: 'Pilih PDF' })).toBeTruthy()
  expect(screen.queryByRole('list', { name: 'Daftar unggahan' })).toBeNull()
})

it('accepts files dropped anywhere on the page', async () => {
  open()
  const drag = (type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true })
    return Object.assign(event, { dataTransfer: { types: ['Files'], files: [pdf('satu.pdf')] } })
  }
  act(() => void window.dispatchEvent(drag('dragover')))
  expect(screen.getByText('Lepaskan untuk mengunggah')).toBeTruthy()
  const drop = drag('drop')
  act(() => void window.dispatchEvent(drop))
  expect(drop.defaultPrevented).toBe(true)
  expect(screen.queryByText('Lepaskan untuk mengunggah')).toBeNull()
  expect(await screen.findByRole('link', { name: /Ditambahkan/ })).toBeTruthy()
})

it('asks before logging out while uploads are running, on any page', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const finish = held('satu.pdf')
  const { router } = open()
  await choose(pdf('satu.pdf'))
  await screen.findByText('Memproses buku dan mencari infonya…')
  await act(() => router.navigate('/'))
  expect(await mayLogOut()).toBe(false)
  expect(confirm.mock.calls[0]![0]).toMatch(/^Unggahan belum selesai\./)
  confirm.mockReturnValue(true)
  expect(await mayLogOut()).toBe(true)
  finish()
  await screen.findByText('Unggahan selesai: 1 buku ditambahkan.')
  confirm.mockClear()
  expect(await mayLogOut()).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
  confirm.mockRestore()
})

it('keeps another question about logging out, and asks both', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  const ask = vi.fn(() => Promise.resolve(false))
  const release = guardLogout(ask)
  const finish = held('satu.pdf')
  open()
  await choose(pdf('satu.pdf'))
  await screen.findByText('Memproses buku dan mencari infonya…')
  expect(await mayLogOut()).toBe(false)
  release()
  expect(await mayLogOut()).toBe(true)
  expect(ask).toHaveBeenCalledOnce()
  expect(confirm).toHaveBeenCalledOnce()
  finish()
  await screen.findByRole('link', { name: /Ditambahkan/ })
  confirm.mockRestore()
})
