// Goal, streak and badges on the first page and on a page of their own (AB-060).
import type { Page } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { type Book, json, unique, type User } from '../support/library.ts'
import { badge, stored } from '../support/pwa.ts'
import { expect, test } from '../support/test.ts'

/** Where the browser is, see `timezoneId` in playwright.config.ts. */
const dayAgo = (days: number) =>
  new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Jakarta' }).format(Date.now() - days * 86_400_000)

async function record({ api }: User, book: Book, pages: number[], daysAgo = 0) {
  const data = { book_id: book.id, day: dayAgo(daysAgo), pages }
  expect((await api.post('/api/reading', { data })).status()).toBe(204)
}
async function readTo({ api }: User, { id }: Book, page: number, minutesAgo = 1) {
  const client_updated_at = new Date(Date.now() - minutesAgo * 60_000).toISOString()
  const data = { page, percentage: (page / 6) * 100, client_updated_at }
  await json(await api.put(`/api/books/${id}/progress`, { data }))
}
/** Its celebration would be above the page; see celebrations.spec.ts. */
async function celebrated({ api }: User, { id }: Book) {
  const answer = await api.patch('/api/achievements', { data: { celebrated_book_id: id } })
  expect(answer.status()).toBe(204)
}
const card = (page: Page) => page.getByRole('region', { name: 'Pencapaian', exact: true })
const editGoal = (page: Page) => page.getByRole('button', { name: 'Ubah target harian' })
const beyond = (page: Page, fontSize: string) =>
  page.evaluate((size) => {
    document.documentElement.style.fontSize = size
    const { scrollWidth, clientWidth } = document.documentElement
    return scrollWidth - clientWidth
  }, fontSize)

test('shows what was read, and what is missing for the next badge', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  isMobile,
}) => {
  const series = unique('Seri')
  const [first, second] = [await newBook(), await newBook()]
  for (const [index, { id }] of [first, second].entries())
    await json(
      await librarian.patch(`/api/books/${id}`, {
        data: { series, series_index: index + 1 },
      }),
    )
  const user = await newUser()
  await record(user, first, [1, 2, 3, 4, 5, 6], 1)
  await record(user, second, [1, 2])
  await readTo(user, first, 6, 5)
  await celebrated(user, first)
  await readTo(user, second, 2)

  const page = await openAs(user)
  await page.goto('/')
  await expect(card(page)).toContainText('2 dari 20 halaman hari ini')
  await expect(card(page)).toContainText('Runtut 2 hari')
  await expect(card(page)).toContainText('Satu seri tamat')
  await expect(card(page)).toContainText('1 buku lagi')
  // All of the card is one link, also where something is drawn: a click at a point, not at the link.
  for (const part of ['svg.lucide-chevron-right', '[role=img]', '.size-16']) {
    const place = card(page).locator(part)
    // Not under the menu at the bottom of a phone.
    await place.evaluate((element) => element.scrollIntoView({ block: 'center' }))
    const { x, y, width, height } = (await place.boundingBox())!
    await page.mouse.click(x + width / 2, y + height / 2)
    await expect(page, part).toHaveURL(/\/achievements$/)
    await page.goBack()
    await expect(card(page)).toBeVisible()
  }
  await card(page)
    .getByRole('link', { name: /lihat pencapaian$/ })
    .click()
  await expect(page.getByRole('heading', { name: 'Pencapaian', level: 1 })).toBeVisible()
  const menu = page
    .getByRole('navigation', { name: 'Navigasi utama' })
    .getByRole('link', { name: 'Beranda' })
  await expect(menu).toHaveAttribute('aria-current', 'page')
  const badges = page.getByRole('region', { name: 'Lencana' })
  await expect(badges.getByRole('listitem')).toHaveCount(6)
  await expect(badges.getByRole('img', { name: 'Sudah didapat' })).toHaveCount(1)
  await expect(badges).toContainText(`Tinggal ${second.title}.`)

  // The goal is kept, and is the same on the first page.
  await editGoal(page).click()
  const dialog = page.getByRole('dialog', { name: 'Target harian' })
  await expect(dialog.getByRole('status')).toContainText(`${second.title} selesai dalam 1 hari`)
  for (const goal of await dialog.getByRole('radio').all()) {
    const { width, height } = (await goal.boundingBox())!
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
  }
  await dialog.getByRole('radio', { name: '50' }).click()
  await dialog.getByRole('button', { name: 'Simpan target' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '2 dari 50 halaman hari ini' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: '2 dari 50 halaman hari ini' })).toBeVisible()
  await page.getByRole('main').getByRole('link', { name: 'Beranda', exact: true }).click()
  await expect(card(page)).toContainText('2 dari 50 halaman hari ini')

  // Below the book on a phone, next to it on a wide screen.
  const book = (await page.getByRole('region', { name: 'Lanjutkan membaca' }).boundingBox())!
  const today = (await card(page).boundingBox())!
  if (isMobile) expect(today.y).toBeGreaterThanOrEqual(book.y + book.height)
  else expect(today.x).toBeGreaterThanOrEqual(book.x + book.width)
})

test('can be used with the keyboard alone', async ({ openAs, newUser, newBook }) => {
  await newBook()
  const page = await openAs(await newUser())
  await page.goto('/')
  await expect(card(page)).toContainText('Satu halaman saja sudah terhitung.')
  await card(page).getByRole('link').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Lencana' })).toBeVisible()
  await editGoal(page).focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Target harian' })
  await expect(dialog.getByRole('radio', { name: '20' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(editGoal(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByRole('radio', { name: '20' })).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  // Radix moves the focus a moment after the key.
  await expect(dialog.getByRole('radio', { name: '10' })).toBeFocused()
  await page.keyboard.press('Space')
  await expect(dialog.getByRole('radio', { name: '10' })).toBeChecked()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '0 dari 10 halaman hari ini' })).toBeVisible()
  await expect(editGoal(page)).toBeFocused()
})

test('keeps the last numbers for when there is no internet', async ({
  openAs,
  newUser,
  newBook,
  problems,
}) => {
  const book = await newBook()
  const user = await newUser()
  await record(user, book, [1, 2, 3])
  await readTo(user, book, 3)
  let page = await openAs(user)
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await page.goto('/')
  await expect(card(page)).toContainText('3 dari 20 halaman hari ini')
  await stored(page)
  const context = page.context()
  await context.setOffline(true)
  await page.close()
  page = await context.newPage()
  await page.goto('/')
  await expect(badge(page)).toBeVisible()
  await expect(card(page)).toContainText('17 lagi. Bacaan offline tetap dihitung.')
  await card(page).getByRole('link').click()
  await expect(page.getByRole('region', { name: 'Lencana' }).getByRole('listitem')).toHaveCount(6)
  await expect(editGoal(page)).toBeDisabled()
  await context.setOffline(false)
  await expect(editGoal(page)).toBeEnabled()
  ignoreOffline(problems)
})

test('stays within a narrow screen, also with long names and large letters', async ({
  openAs,
  newUser,
  newBook,
  librarian,
}) => {
  const long = 'Pertanggungjawabannya'.repeat(3)
  const [first, second] = [await newBook(), await newBook()]
  const series = unique('Seri')
  for (const [index, { id }] of [first, second].entries())
    await json(
      await librarian.patch(`/api/books/${id}`, {
        data: {
          series,
          series_index: index + 1,
          title: `${unique('Panjang')}${long}`,
        },
      }),
    )
  const user = await newUser()
  await record(user, first, [1, 2, 3, 4, 5, 6])
  await readTo(user, first, 6, 5)
  await celebrated(user, first)
  await record(user, second, [1])
  await readTo(user, second, 1)
  const page = await openAs(user)
  await page.setViewportSize({ width: 320, height: 700 })
  for (const path of ['/', '/achievements']) {
    await page.goto(path)
    await expect(page.getByText('Satu seri tamat').first()).toBeVisible()
    for (const size of ['100%', '150%'])
      expect(await beyond(page, size), `${path} at ${size}`).toBeLessThanOrEqual(0)
    // The words are not squeezed next to the ring, and the names of the days not into each other.
    const goal = (await page.getByRole('heading', { name: /halaman hari ini/ }).boundingBox())!
    expect(goal.width).toBeGreaterThan(150)
    const week = page.getByRole('list', { name: 'Minggu ini' }).getByRole('listitem')
    for (const day of await week.all())
      expect(await day.evaluate((item) => item.scrollWidth <= item.clientWidth)).toBe(true)
  }
  await editGoal(page).click()
  const dialog = page.getByRole('dialog', { name: 'Target harian' })
  await expect(dialog.getByRole('status')).toContainText(long)
  await dialog.getByRole('button', { name: 'Simpan target' }).scrollIntoViewIfNeeded()
  await expect(dialog.getByRole('button', { name: 'Simpan target' })).toBeInViewport()
  const isInside = await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)
  expect(isInside).toBe(true)
})
