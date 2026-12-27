import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient } from '@/app/query-client'
import { toast } from '@/components/toast'
import { currentUserQuery, endSession, startSession, type User } from '@/features/auth/current-user'
import { forgetWork, mayReload } from '@/lib/unsaved-work'
import { server } from '@/mocks/node'
import { BookReviews } from './BookReviews'
import { reviewsQuery, type Review } from './queries'

const ME = 2
let reviews: Review[]
let requests: string[]
let sent: unknown[]
/** Ketikan bertahan di memori, jadi setiap test punya bukunya sendiri. */
let bookId = 0

const review = (id: number, change: Partial<Review> = {}): Review => ({
  id,
  book_id: bookId,
  owner: { id: 100 + id, display_name: `Pembaca ${id}` },
  rating: 4,
  comment: `Komentar ${id}`,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...change,
})
const mine = (change: Partial<Review> = {}) =>
  review(50, { owner: { id: ME, display_name: 'Budi' }, ...change })
const failure = (status: number, code: string) =>
  HttpResponse.json({ error: { code, message: `Pesan ${code}` } }, { status })

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  bookId += 1
  reviews = []
  requests = []
  sent = []
  server.use(
    http.get('*/api/books/:id/reviews', ({ request }) => {
      const query = new URL(request.url).searchParams
      const [start, limit] = [Number(query.get('cursor') ?? 0), Number(query.get('limit'))]
      const end = start + limit
      const sum = reviews.reduce((total, { rating }) => total + rating, 0)
      return HttpResponse.json({
        summary: {
          average: reviews.length ? sum / reviews.length : null,
          count: reviews.length,
          rating_counts: [1, 2, 3, 4, 5].map(
            (rating) => reviews.filter((item) => item.rating === rating).length,
          ),
        },
        mine: reviews.find(({ owner }) => owner.id === ME) ?? null,
        items: reviews.slice(start, end),
        next_cursor: end < reviews.length ? String(end) : null,
      })
    }),
    http.put('*/api/books/:id/reviews/mine', async ({ request }) => {
      const body = (await request.json()) as Pick<Review, 'rating' | 'comment'>
      sent.push(body)
      const old = reviews.find(({ owner }) => owner.id === ME)
      const saved = { ...mine(), ...body, ...(old && { updated_at: '2026-01-02T00:00:00Z' }) }
      reviews = [saved, ...reviews.filter((item) => item !== old)]
      return HttpResponse.json(saved, { status: old ? 200 : 201 })
    }),
    http.delete('*/api/reviews/:id', ({ params }) => {
      requests.push(`DELETE ${String(params.id)}`)
      reviews = reviews.filter(({ id }) => id !== Number(params.id))
      return new HttpResponse(null, { status: 204 })
    }),
  )
})
afterEach(() => {
  forgetWork(null)
  toast.dismiss()
  vi.restoreAllMocks()
  server.resetHandlers()
})
afterAll(() => server.close())

function open(role: User['role'] = 'reader') {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false } })
  client.setQueryData(currentUserQuery.queryKey, { id: ME, role } as User)
  const view = render(
    <QueryClientProvider client={client}>
      <BookReviews bookId={bookId} className="" />
    </QueryClientProvider>,
  )
  return { client, ...view }
}
const star = (rating: number) =>
  screen.findByRole<HTMLInputElement>('radio', { name: new RegExp(`^${rating} bintang`) })
const comment = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^Komentar/ })
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

it('writes the first review', async () => {
  open()
  await userEvent.click(await star(4))
  expect(screen.getByText('Jadilah yang pertama mengulas buku ini.')).toBeTruthy()
  await userEvent.type(comment(), 'Bagus{Enter}sekali ')
  await press('Kirim ulasan')
  await screen.findByRole('heading', { name: 'Ulasan Anda' })
  expect(sent).toEqual([{ rating: 4, comment: 'Bagus\nsekali' }])
  expect(screen.queryByRole('form')).toBeNull()
  await screen.findByText('1 ulasan')
  expect(screen.getByText('4 bintang: 1 ulasan')).toBeTruthy()
  // Tidak dua kali: ulasan sendiri tidak ada lagi di daftarnya.
  expect(screen.getAllByText(/Bagus\s+sekali/)).toHaveLength(1)
})

it('chooses the rating with the keyboard', async () => {
  open()
  await star(1)
  await userEvent.tab()
  expect(document.activeElement).toBe(await star(1))
  await userEvent.keyboard(' {ArrowRight}{ArrowRight}')
  expect((await star(3)).checked).toBe(true)
})

it('asks for a rating, and refuses a comment that is too long', async () => {
  open()
  const first = await star(1)
  await press('Kirim ulasan')
  const problem = 'Pilih jumlah bintangnya dulu.'
  await screen.findByText(problem)
  expect(document.activeElement).toBe(first)
  await userEvent.click(await star(5))
  expect(screen.queryByText(problem)).toBeNull()
  await userEvent.click(comment())
  await userEvent.paste('😀'.repeat(2000))
  expect(screen.queryByText(/paling panjang/)).toBeNull()
  await userEvent.paste('a')
  expect(screen.getByText('Komentar paling panjang 2.000 karakter.')).toBeTruthy()
  await press('Kirim ulasan')
  expect(sent).toEqual([])
})

it('keeps what was typed when saving fails, also on another page meanwhile', async () => {
  server.use(http.put('*/api/books/:id/reviews/mine', () => failure(500, 'internal_error'), { once: true }))
  const { unmount } = open()
  await userEvent.click(await star(2))
  await userEvent.type(comment(), 'Panjang sekali')
  await press('Kirim ulasan')
  await screen.findByText('Ulasan belum tersimpan. Pesan internal_error')
  expect(comment().value).toBe('Panjang sekali')
  unmount()
  open()
  expect((await star(2)).checked).toBe(true)
  expect(comment().value).toBe('Panjang sekali')
  await press('Kirim ulasan')
  await screen.findByRole('heading', { name: 'Ulasan Anda' })
})

it('keeps the form when the review arrives from another tab', async () => {
  const { client } = open()
  await userEvent.click(await star(2))
  await userEvent.type(comment(), 'Belum selesai')
  reviews = [mine({ comment: 'Dari tab lain' })]
  await act(() => client.invalidateQueries({ queryKey: reviewsQuery(bookId).queryKey }))
  await screen.findByRole('button', { name: 'Simpan perubahan' })
  expect(comment().value).toBe('Belum selesai')
  await press('Batal')
  expect(screen.getByText('Dari tab lain')).toBeTruthy()
})

it('changes and deletes the own review', async () => {
  reviews = [mine({ rating: 3, comment: 'Lama' }), review(1)]
  open()
  await userEvent.click(await screen.findByRole('button', { name: 'Ubah ulasan' }))
  expect((await star(3)).checked).toBe(true)
  await userEvent.clear(comment())
  await press('Simpan perubahan')
  await screen.findByText(/· diubah/)
  expect(sent).toEqual([{ rating: 3, comment: '' }])

  await press('Hapus ulasan')
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Hapus ulasan Anda?' }))
  await userEvent.click(dialog.getByRole('button', { name: 'Hapus ulasan' }))
  await screen.findByRole('button', { name: 'Kirim ulasan' })
  expect(requests).toEqual(['DELETE 50'])
  expect(screen.getByText('Komentar 1')).toBeTruthy()
})

it('is unsaved work only while it differs from the saved review', async () => {
  reviews = [mine({ rating: 3, comment: 'Lama' })]
  const { client } = open()
  await userEvent.click(await screen.findByRole('button', { name: 'Ubah ulasan' }))
  expect(mayReload(client)).toBe(true)
  await userEvent.type(comment(), '!')
  expect(mayReload(client)).toBe(false)
  await userEvent.type(comment(), '{Backspace}')
  expect(mayReload(client)).toBe(true)
  await userEvent.click(await star(4))
  expect(mayReload(client)).toBe(false)
  await press('Batal')
  expect(mayReload(client)).toBe(true)
})

it.each([
  ['logging out', () => endSession(), ''],
  ['somebody else signs in', () => startSession(createQueryClient(), { id: 9 } as User), ''],
  ['the same user signs in again', () => startSession(createQueryClient(), { id: ME } as User), 'Rahasia'],
])('what was typed after %s', async (_, happen, left) => {
  const { client, unmount } = open()
  await star(1)
  await userEvent.type(comment(), 'Rahasia')
  expect(mayReload(client)).toBe(false)
  // The session has ended: the login page.
  unmount()
  expect(mayReload(client)).toBe(false)
  happen()
  expect(mayReload(client)).toBe(left === '')
  open()
  await star(1)
  expect(comment().value).toBe(left)
  await userEvent.clear(comment())
})

it('lets an admin delete any review, but write none', async () => {
  reviews = [review(1), review(2)]
  open('admin')
  await userEvent.click(await screen.findByRole('button', { name: 'Hapus ulasan Pembaca 2' }))
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.queryByRole('radio')).toBeNull()
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Hapus ulasan Pembaca 2?' }))
  // Pemiliknya lebih dulu menghapusnya.
  server.use(http.delete('*/api/reviews/:id', () => failure(404, 'not_found')))
  reviews = [review(1)]
  await userEvent.click(dialog.getByRole('button', { name: 'Hapus ulasan' }))
  await waitFor(() => expect(screen.queryByText('Komentar 2')).toBeNull())
  expect(screen.getByText('Komentar 1')).toBeTruthy()
})

it('offers other readers no way to delete a review', async () => {
  reviews = [review(1)]
  open('contributor')
  await screen.findByText('Komentar 1')
  expect(screen.queryByRole('button', { name: /Hapus/ })).toBeNull()
})

it('loads more, and tries again after a failure', async () => {
  reviews = Array.from({ length: 12 }, (_, index) => review(index + 1))
  open()
  await screen.findByText('Komentar 10')
  expect(screen.queryByText('Komentar 11')).toBeNull()
  server.use(http.get('*/api/books/:id/reviews', () => failure(500, 'internal_error'), { once: true }))
  await press('Muat ulasan lainnya')
  await screen.findByText(/Ulasan berikutnya gagal dimuat\. Pesan internal_error/)
  expect(screen.getByText('Komentar 1')).toBeTruthy()
  await press('Coba lagi')
  await screen.findByText('Komentar 12')
  expect(screen.queryByRole('button', { name: /Muat|Coba/ })).toBeNull()
})

it('explains a failure and tries again', async () => {
  server.use(http.get('*/api/books/:id/reviews', () => failure(500, 'internal_error'), { once: true }))
  open()
  await screen.findByText('Ulasan gagal dimuat. Pesan internal_error')
  await press('Coba lagi')
  await screen.findByText('Jadilah yang pertama mengulas buku ini.')
})

it('shows comments as text, and folds long ones', async () => {
  reviews = [
    review(1, { comment: '<img src=x onerror=alert(1)> **tebal**' }),
    review(2, { comment: 'baris\n'.repeat(20) }),
  ]
  const { container } = open()
  await screen.findByText('<img src=x onerror=alert(1)> **tebal**')
  expect(container.querySelector('img')).toBeNull()
  const more = screen.getByRole('button', { name: 'Selengkapnya' })
  expect(more.getAttribute('aria-expanded')).toBe('false')
  await userEvent.click(more)
  expect(screen.getByRole('button', { name: 'Lebih sedikit' })).toBeTruthy()
})
