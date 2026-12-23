import { QueryClientProvider } from '@tanstack/react-query'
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
import { mockOperations } from '@/mocks/handlers.generated'
import { server } from '@/mocks/node'
import { Component as UploadPage } from '../UploadPage'
import { closeQueue } from './open-queue'

vi.mock('./cover', () => ({ renderCover: async () => null }))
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
      { path: '/admin/upload', element: <UploadPage /> },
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

it('retries a failed file and keeps the keyboard focus in its row', async () => {
  answers['satu.pdf'] = () => failure(403, 'forbidden')
  open()
  await choose(pdf('satu.pdf'))
  const retry = await screen.findByRole('button', { name: /Coba lagi/ })
  let finish = () => {}
  answers['satu.pdf'] = () =>
    new Promise((resolve) => {
      finish = () => resolve(HttpResponse.json(examples.created))
    })
  await userEvent.click(retry)
  await screen.findByText('Memproses buku…')
  await waitFor(() => {
    finish()
    expect(screen.getByRole('link', { name: /Ditambahkan/ })).toBeTruthy()
  })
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
  await screen.findByText('Memproses buku…')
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
