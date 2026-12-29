// What an admin sees of the reading of somebody else (PRD D43), also what is private.
import type { Page } from '@playwright/test'
import { type Book, json, unique, type User } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

const SECRET = { shelf: 'Rak rahasia', quote: 'kutipan rahasia', note: 'komentar rahasia', label: 'tanda rahasia' }

/** Progress, a private shelf, and private annotations. Returns the ids. */
async function read(user: User, book: Book) {
  const add = async (path: string, data: object) =>
    (await json<{ id: number }>(await user.api.post(`/api/${path}`, { data }))).id
  const position = { page: 3, percentage: 50, client_updated_at: '2026-01-02T03:04:05Z' }
  await json(await user.api.put(`/api/books/${book.id}/progress`, { data: position }))
  const shelf = await add('shelves', { name: SECRET.shelf })
  expect((await user.api.post(`/api/shelves/${shelf}/books/${book.id}`)).ok()).toBe(true)
  const mark = { book_id: book.id, page: 2, quote: SECRET.quote, rects: [[0.2, 0.3, 0.5, 0.03]] }
  const highlight = await add('highlights', mark)
  await add('notes', { book_id: book.id, highlight_id: highlight, body: SECRET.note })
  await add('bookmarks', { book_id: book.id, page: 1, label: SECRET.label })
  return { shelf, highlight }
}

/** Everything that `user` has, as the server tells them. */
async function stateOf(user: User, book: Book) {
  const get = async (path: string) => json<unknown>(await user.api.get(`/api/${path}`))
  const [shelves, ...others] = await Promise.all([
    json<{ items: { owner: { id: number } }[] }>(await user.api.get('/api/shelves')),
    ...[`books/${book.id}/progress`, 'books/continue-reading', `books/${book.id}/annotations`].map(get),
  ])
  // The server adds the public shelves of everybody, which other tests change at the same time.
  return [shelves.items.filter(({ owner }) => owner.id === user.id), ...others]
}

const overflows = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)

test('an admin sees the books, shelves and annotations of a user, and changes nothing', async ({
  newUser,
  newBook,
  openAs,
}) => {
  const [admin, book] = [await newUser('admin'), await newBook()]
  const user = await newUser('reader', `Pembaca dengan nama yang panjang sekali ${unique('x')}`)
  const { shelf } = await read(user, book)
  const before = [await stateOf(user, book), await stateOf(admin, book)]
  const page = await openAs(admin)
  const books = page.getByRole('list', { name: 'Buku', exact: true })

  await page.goto('/admin/users')
  // Anywhere on the row, but the button at its end still opens the menu.
  const row = page.getByRole('list', { name: 'Pengguna' }).getByRole('listitem').filter({ hasText: user.email })
  await row.getByRole('button', { name: /^Tindakan untuk/ }).click()
  await expect(page.getByRole('menuitem', { name: 'Atur ulang kata sandi' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await row.click({ position: { x: 20, y: 30 } })

  await expect(page.getByRole('heading', { level: 1, name: user.name })).toBeVisible()
  await expect(page).toHaveURL(`/admin/users/${user.id}`)
  await expect(books.getByRole('listitem')).toHaveText(
    new RegExp(`${book.title}.*Sedang dibaca · halaman 3 dari 6.*Terakhir dibaca .*50%`),
  )
  expect(await overflows(page)).toBe(false)

  await page.getByRole('tab', { name: 'Rak' }).click()
  await page.getByRole('link', { name: new RegExp(`${SECRET.shelf}.*1 buku.*Privat`) }).click()
  await expect(page).toHaveURL(`/admin/users/${user.id}/shelves/${shelf}`)
  await expect(page.getByRole('heading', { level: 1, name: SECRET.shelf })).toBeVisible()
  // The progress of the user, not of the admin, who never opened the book.
  await expect(books.getByRole('listitem')).toHaveText(new RegExp(`${book.title}.*halaman 3 dari 6.*50%`))
  expect(await overflows(page)).toBe(false)

  // To the usual page of the book, and all the way back with the button of the browser.
  await books.getByRole('link').click()
  await expect(page).toHaveURL(`/books/${book.id}`)
  await expect(page.getByRole('link', { name: 'Aktivitas pengguna' })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: SECRET.shelf })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('tab', { name: 'Rak' })).toHaveAttribute('aria-selected', 'true')
  await page.goBack()
  await expect(page.getByRole('tab', { name: 'Bacaan' })).toHaveAttribute('aria-selected', 'true')

  // A shared address opens the same section.
  await page.goto(`/admin/users/${user.id}?tab=annotations`)
  await page.getByRole('link', { name: new RegExp(`${book.title}.*1 bookmark.*1 highlight.*1 catatan`) }).click()
  await expect(page.getByRole('list', { name: 'Anotasi' }).getByRole('listitem')).toHaveText([
    new RegExp(`${SECRET.label}.*Bookmark.*Halaman 1.*Privat`),
    new RegExp(`${SECRET.quote}.*${SECRET.note}.*Highlight kuning.*Halaman 2.*Privat`),
  ])
  expect(await overflows(page)).toBe(false)
  await expect(page).toHaveTitle(/^Aktivitas pengguna/)

  expect([await stateOf(user, book), await stateOf(admin, book)]).toEqual(before)
})

test('the usual pages still hide from an admin what is private', async ({ newUser, newBook, openAs }) => {
  const [admin, user, book] = [await newUser('admin'), await newUser(), await newBook()]
  const { shelf, highlight } = await read(user, book)
  for (const path of [`shelves/${shelf}`, `shelves/${shelf}/books`, `highlights/${highlight}`]) {
    expect((await admin.api.get(`/api/${path}`)).status(), path).toBe(404)
  }
  const page = await openAs(admin)
  await page.goto(`/shelves/${shelf}`)
  await expect(page.getByRole('heading', { name: 'Rak tidak ditemukan' })).toBeVisible()
})

test('nothing stays in the browser for the next account', async ({
  newUser,
  newBook,
  openAs,
  isMobile,
}) => {
  const [admin, user, book] = [await newUser('admin'), await newUser(), await newBook()]
  const contributor = await newUser('contributor')
  await read(user, book)
  const page = await openAs(admin)
  await page.goto(`/admin/users/${user.id}?tab=shelves`)
  await expect(page.getByText(SECRET.shelf)).toBeVisible()
  await page.getByRole('tab', { name: 'Anotasi' }).click()
  await page.getByRole('link', { name: new RegExp(book.title) }).click()
  await expect(page.getByText(SECRET.quote)).toBeVisible()
  const stored = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state]))
  expect(await stored()).not.toContain('rahasia')

  const account = (name: string) =>
    page.getByRole('button', { name: isMobile ? 'Akun dan tema' : `Akun ${name}` })
  await account(admin.name).click()
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await page.getByLabel('Email').fill(contributor.email)
  await page.getByLabel('Kata sandi', { exact: true }).fill(contributor.password)
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(account(contributor.name)).toBeVisible()
  expect(await stored()).not.toContain('rahasia')

  const answers: string[] = []
  page.on('request', (request) => answers.push(new URL(request.url()).pathname))
  await page.goto(`/admin/users/${user.id}?tab=shelves`)
  await expect(page.getByRole('heading', { name: 'Khusus admin' })).toBeVisible()
  await expect(page.getByText(/rahasia/)).toHaveCount(0)
  expect(answers.filter((path) => path.startsWith('/api/users'))).toEqual([])
  for (const path of ['reading', 'shelves', 'annotations/books', `books/${book.id}/annotations`]) {
    expect((await page.request.get(`/api/users/${user.id}/${path}`)).status(), path).toBe(403)
  }
})
