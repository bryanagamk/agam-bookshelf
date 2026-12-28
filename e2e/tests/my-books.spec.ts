// The shelf "Buku Saya", which contributors have as soon as they uploaded a book (AB-070).
import type { Page } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { json, sample, type Sample, unique, upload, type User } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })
const books = (page: Page) => page.getByRole('list', { name: 'Buku', exact: true }).getByRole('listitem')
const ownShelves = (page: Page) => page.getByRole('region', { name: 'Rak saya' })
const shelfLink = (page: Page) => ownShelves(page).getByRole('link', { name: /^Buku Saya/ })
const inSidebar = (page: Page) =>
  page.getByRole('list', { name: 'Rak saya' }).getByRole('link', { name: 'Buku Saya', exact: true })
const manage = (page: Page, { title }: Sample) => page.getByRole('button', { name: `Kelola “${title}”` })

/** The page of the shelves has loaded, and has no such shelf. */
async function expectNoShelf(page: Page) {
  await page.goto('/shelves')
  await expect(page.getByRole('heading', { name: 'Belum ada rak' })).toBeVisible()
  await expect(page.getByText('Buku Saya', { exact: true })).toHaveCount(0)
}

async function remove(page: Page, book: Sample) {
  await books(page).filter({ hasText: book.title }).hover()
  await manage(page, book).click()
  await page.getByRole('menuitem', { name: /Hapus buku/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus buku' }).click()
  await expect(books(page).filter({ hasText: book.title })).toHaveCount(0)
}

const expectNoOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)

test('the shelf comes with the first upload and goes with the last book', async ({
  openAs,
  newUser,
  isMobile,
}) => {
  const [first, secret] = [sample(), sample()]
  const page = await openAs(await newUser('contributor'))
  await expectNoShelf(page)
  await page.goto('/shelves/mine')
  await expect(page.getByRole('heading', { name: 'Belum ada buku unggahan' })).toBeVisible()
  await page.getByRole('main').getByRole('link', { name: 'Unggah buku' }).click()
  const add = async (book: Sample) => {
    await page
      .getByLabel('Pilih PDF')
      .setInputFiles({ name: 'buku.pdf', mimeType: 'application/pdf', buffer: book.pdf })
    await expect(
      page.getByRole('list', { name: 'Daftar unggahan' }).getByRole('listitem').filter({ hasText: book.title }),
    ).toContainText('Ditambahkan')
  }
  await add(first)
  // Without loading anything again.
  if (!isMobile) await expect(inSidebar(page)).toBeVisible()
  await page.getByRole('radio', { name: 'Hanya saya saja' }).check()
  await add(secret)

  await page.getByRole('navigation', { name: 'Navigasi utama' }).getByRole('link', { name: 'Rak', exact: true }).click()
  await shelfLink(page).click()
  await expect(heading(page, 'Buku Saya')).toBeVisible()
  await expect(books(page)).toHaveCount(2)
  await expect(books(page).filter({ hasText: secret.title })).toContainText('Privat')
  await expect(books(page).filter({ hasText: first.title })).not.toContainText('Privat')
  for (const name of [/Ubah nama|Ganti nama/, /Hapus rak/, /Simpan “/])
    await expect(page.getByRole('button', { name })).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(0)

  await remove(page, first)
  await expect(heading(page, 'Buku Saya')).toBeVisible()
  await expect(books(page)).toHaveCount(1)
  await remove(page, secret)
  await expect(page.getByRole('heading', { name: 'Belum ada buku unggahan' })).toBeVisible()
  await expect(inSidebar(page)).toHaveCount(0)
  await expectNoShelf(page)
})

test('a book is edited and made private from the shelf, which then is as it was', async ({
  openAs,
  newUser,
}) => {
  const contributor = await newUser('contributor')
  const book = await upload(contributor.api, sample())
  await upload(contributor.api, sample())
  const page = await openAs(contributor)
  await page.goto('/shelves/mine?sort=title')
  await books(page).filter({ hasText: book.title }).hover()
  await manage(page, book).click()
  await page.getByRole('menuitem', { name: 'Edit buku' }).click()
  await page.getByRole('radio', { name: 'Hanya saya saja' }).check()
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(heading(page, 'Buku Saya')).toBeVisible()
  expect(new URL(page.url()).search).toBe('?sort=title')
  await expect(books(page).filter({ hasText: book.title })).toContainText('Privat')

  await books(page).filter({ hasText: book.title }).getByRole('link').click()
  await expect(heading(page, book.title)).toBeVisible()
  await page.getByRole('main').getByRole('link', { name: 'Buku Saya' }).click()
  await expect(heading(page, 'Buku Saya')).toBeVisible()
})

test('nobody sees the uploads of somebody else there', async ({ openAs, newUser }) => {
  const [one, two, reader, admin] = [
    await newUser('contributor'),
    await newUser('contributor'),
    await newUser('reader'),
    await newUser('admin'),
  ]
  const [open, secret, other] = [
    await upload(one.api, sample()),
    await upload(one.api, sample(), undefined, true),
    await upload(two.api, sample()),
  ]
  const uploadsOf = async (user: User, more = '') => {
    const answer = await user.api.get(`/api/books?uploaded_by_me=true&limit=100${more}`)
    return (await json<{ items: { id: number }[] }>(answer)).items.map(({ id }) => id).sort((a, b) => a - b)
  }
  expect(await uploadsOf(one)).toEqual([open.id, secret.id])
  expect(await uploadsOf(two)).toEqual([other.id])
  expect(await uploadsOf(two, `&uploaded_by=${one.id}&user_id=${one.id}`)).toEqual([other.id])
  expect(await uploadsOf(reader)).toEqual([])
  expect(await uploadsOf(admin)).toEqual([])

  // A shelf that happens to have the same name still works.
  const name = 'Buku Saya'
  const made = await json<{ id: number }>(
    await two.api.post('/api/shelves', { data: { name, is_public: true } }),
  )
  expect((await two.api.post(`/api/shelves/${made.id}/books/${open.id}`)).ok()).toBe(true)
  const page = await openAs(two)
  await page.goto('/shelves')
  await expect(shelfLink(page)).toHaveCount(2)
  await shelfLink(page).filter({ hasText: 'Semua buku yang Anda unggah' }).click()
  await expect(page).toHaveURL(/\/shelves\/mine$/)
  await expect(books(page)).toHaveCount(1)
  await expect(books(page)).toContainText(other.title)
  await page.goBack()
  await shelfLink(page).filter({ hasText: '1 buku' }).click()
  await expect(page).toHaveURL(new RegExp(`/shelves/${made.id}$`))
  await expect(books(page)).toContainText(open.title)

  for (const user of [reader, admin]) {
    const theirs = await openAs(user)
    await expectNoOwnShelf(theirs)
    await theirs.goto('/shelves/mine')
    await expect(theirs.getByRole('heading', { name: 'Khusus kontributor' })).toBeVisible()
    await expect(theirs.getByText(open.title)).toHaveCount(0)
  }
})

/** Public shelves of others may have any name. */
async function expectNoOwnShelf(page: Page) {
  await page.goto('/shelves')
  await expect(page.getByRole('heading', { name: 'Belum ada rak' })).toBeVisible()
  await expect(page.locator('a[href="/shelves/mine"]')).toHaveCount(0)
}

test('the shelf follows the role', async ({ openAs, newUser, root }) => {
  const user = await newUser('contributor')
  const book = await upload(user.api, sample(), undefined, true)
  const page = await openAs(user)
  await page.goto('/shelves/mine')
  await expect(books(page)).toHaveCount(1)
  const become = async (role: string) =>
    json(await root.patch(`/api/users/${user.id}`, { data: { role } }))

  // While the shelf is open: the server refuses, and the page notices.
  await become('reader')
  await books(page).hover()
  await manage(page, book).click()
  await page.getByRole('menuitem', { name: /Hapus buku/ }).click()
  await expect(page.getByText(/Khusus kontributor|Dampak penghapusan gagal dimuat/).first()).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Khusus kontributor' })).toBeVisible()
  await expectNoOwnShelf(page)

  await become('contributor')
  await page.reload()
  await expect(shelfLink(page)).toBeVisible()
  await shelfLink(page).click()
  await expect(books(page)).toContainText(book.title)
})

test('the shelf fits on a narrow screen and needs the internet', async ({ openAs, newUser, problems }) => {
  const contributor = await newUser('contributor')
  const book = await upload(contributor.api, sample(`${unique('Panjang')} ${'sekali judulnya '.repeat(8)}`.trim()), undefined, true)
  const page = await openAs(contributor)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/shelves')
  await expect(shelfLink(page)).toBeVisible()
  await expectNoOverflow(page)
  await page.goto('/shelves/mine')
  await expect(books(page)).toHaveCount(1)
  await expectNoOverflow(page)
  await manage(page, book).click()
  await expect(page.getByRole('menuitem', { name: /Hapus buku/ })).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')

  await page.context().setOffline(true)
  await expect(page.getByRole('link', { name: 'Unggah buku' })).toHaveCount(0)
  await expect(manage(page, book)).toHaveCount(0)
  await page.goto('/shelves')
  await expect(page.getByRole('heading', { name: 'Butuh internet' })).toBeVisible()
  await page.goto('/shelves/mine')
  await expect(page.getByRole('heading', { name: 'Butuh internet' })).toBeVisible()
  await page.context().setOffline(false)
  await expect(books(page)).toHaveCount(1)
  ignoreOffline(problems)
})
