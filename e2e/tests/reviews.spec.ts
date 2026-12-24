import type { Page } from '@playwright/test'
import { type Book, json, type User } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

const section = (page: Page) => page.getByRole('region', { name: 'Ulasan' })
const others = (page: Page) => section(page).getByRole('list', { name: 'Daftar ulasan' })

async function openReviews(page: Page, book: Book) {
  await page.goto(`/books/${book.id}`)
  await expect(section(page).getByRole('heading', { name: 'Ulasan', exact: true })).toBeVisible()
}

/** Like a finger or a mouse, on the star itself: the radio button is not visible. */
const pickStars = (page: Page, rating: number) =>
  section(page)
    .locator('label')
    .filter({ has: page.getByRole('radio', { name: new RegExp(`^${rating} bintang`) }) })
    .click()

async function review(user: User, book: Book, rating: number, comment = '') {
  const path = `/api/books/${book.id}/reviews/mine`
  await json(await user.api.put(path, { data: { rating, comment } }))
}

test('a reader reviews a book; others see it, also after a change, until it is deleted', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const book = await newBook()
  const rani = await newUser('reader', 'Rani Pengulas')
  const [page, other] = [await openAs(rani), await openAs(await newUser('contributor'))]
  await openReviews(page, book)
  await expect(section(page)).toContainText('Belum ada rating.')
  await pickStars(page, 4)
  const comment = section(page).getByRole('textbox', { name: /^Komentar/ })
  await comment.fill('Baris satu\n<b>Baris dua</b>')
  await section(page).getByRole('button', { name: 'Kirim ulasan' }).click()
  await expect(page.getByText('Ulasan disimpan')).toBeVisible()
  await expect(section(page).getByRole('heading', { name: 'Ulasan Anda' })).toBeVisible()
  await expect(section(page)).toContainText('1 ulasan')

  await openReviews(other, book)
  const item = others(other).getByRole('listitem')
  await expect(item.getByRole('heading', { name: 'Rani Pengulas' })).toBeVisible()
  await expect(item.getByRole('img', { name: '4 dari 5 bintang' })).toBeVisible()
  await expect(item).toContainText('<b>Baris dua</b>') // as text, not as HTML
  await expect(item.getByRole('button')).toHaveCount(0)

  await section(page).getByRole('button', { name: 'Ubah ulasan' }).click()
  await pickStars(page, 2)
  await comment.fill('Berubah pikiran')
  await section(page).getByRole('button', { name: 'Simpan perubahan' }).click()
  await expect(section(page).getByText('Berubah pikiran')).toBeVisible()
  await expect(comment).toBeHidden()
  await page.reload()
  await expect(section(page).getByText('Berubah pikiran')).toBeVisible()
  await openReviews(other, book)
  await expect(item).toContainText('Berubah pikiran')
  await expect(item.getByRole('img', { name: '2 dari 5 bintang' })).toBeVisible()

  await section(page).getByRole('button', { name: 'Hapus ulasan' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hapus ulasan' }).click()
  await expect(page.getByText('Ulasan dihapus')).toBeVisible()
  await expect(section(page).getByRole('button', { name: 'Kirim ulasan' })).toBeVisible()
  await openReviews(other, book)
  await expect(section(other)).toContainText('Belum ada rating.')
  await expect(others(other)).toHaveCount(0)
})

test('a contributor writes a review with the keyboard', async ({ openAs, newUser, newBook }) => {
  const page = await openAs(await newUser('contributor'))
  await openReviews(page, await newBook())
  await section(page).getByRole('radio', { name: /^1 bintang/ }).focus()
  await page.keyboard.press('Space')
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowRight')
  await expect(section(page).getByRole('radio', { name: /^5 bintang/ })).toBeChecked()
  await page.keyboard.press('Tab')
  await page.keyboard.type('Tanpa tetikus')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(section(page).getByRole('heading', { name: 'Ulasan Anda' })).toBeVisible()
  await expect(section(page)).toContainText('Tanpa tetikus')
})

test('an admin has no form, but deletes the review of somebody else', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const book = await newBook()
  const [rani, budi] = [await newUser('reader', 'Rani Pengulas'), await newUser('reader', 'Budi Pengulas')]
  await review(rani, book, 1, 'Tidak pantas')
  await review(budi, book, 5, 'Baik-baik saja')
  const page = await openAs(await newUser('admin'))
  await openReviews(page, book)
  await expect(others(page).getByRole('listitem')).toHaveCount(2)
  await expect(section(page).getByRole('radio')).toHaveCount(0)
  await expect(section(page).getByRole('textbox')).toHaveCount(0)
  await section(page).getByRole('button', { name: 'Hapus ulasan Rani Pengulas' }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Hapus ulasan Rani Pengulas?' })
  await dialog.getByRole('button', { name: 'Hapus ulasan' }).click()
  await expect(others(page).getByRole('listitem')).toHaveCount(1)
  await expect(others(page)).toContainText('Baik-baik saja')
  await expect(section(page)).toContainText('1 ulasan')

  const owner = await openAs(rani)
  await openReviews(owner, book)
  await expect(section(owner).getByRole('button', { name: 'Kirim ulasan' })).toBeVisible()
  await expect(owner.getByText('Tidak pantas')).toHaveCount(0)
})

test('what was typed survives a failed save and an expired session', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const user = await newUser()
  const page = await openAs(user)
  await openReviews(page, await newBook())
  await pickStars(page, 3)
  const comment = section(page).getByRole('textbox', { name: /^Komentar/ })
  await comment.fill('Jangan sampai hilang')
  await page.context().clearCookies()
  await section(page).getByRole('button', { name: 'Kirim ulasan' }).click()
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Kata sandi', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Masuk', exact: true }).click()
  await expect(comment).toHaveValue('Jangan sampai hilang')
  await expect(section(page).getByRole('radio', { name: /^3 bintang/ })).toBeChecked()
  await section(page).getByRole('button', { name: 'Kirim ulasan' }).click()
  await expect(section(page).getByRole('heading', { name: 'Ulasan Anda' })).toBeVisible()
})

test('stars are large enough for a finger, and the page does not scroll sideways', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const book = await newBook()
  await review(await newUser('reader', 'N'.repeat(50)), book, 4, 'x'.repeat(2000))
  const page = await openAs(await newUser())
  await openReviews(page, book)
  await expect(others(page).getByRole('listitem')).toHaveCount(1)
  const stars = section(page).getByRole('radio').locator('xpath=..')
  await expect(stars).toHaveCount(5)
  for (const star of await stars.all()) {
    const box = (await star.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0)
})
