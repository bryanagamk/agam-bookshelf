// Which pages count as read, and how that reaches the server (AB-060). The waiting is done by the
// clock of the page, so that the tests need not take as long as reading does.
import type { Page } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { type Book, json, type User } from '../support/library.ts'
import { badge, menu, stored } from '../support/pwa.ts'
import type { Reader } from '../support/reader.ts'
import { expect, test } from '../support/test.ts'

const DAY = 86_400_000
/** Where the browser is, see `timezoneId` in playwright.config.ts. */
const dayAgo = (days: number) =>
  new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Jakarta' }).format(Date.now() - days * DAY)

const card = (page: Page) => page.getByRole('region', { name: 'Pencapaian', exact: true })
const achievements = async ({ api }: User) =>
  json<{ pages_today: number; streak: number; week: string[] }>(
    await api.get(`/api/achievements?today=${dayAgo(0)}`),
  )
const pagesToday = async (user: User) => (await achievements(user)).pages_today
const storedPage = async ({ api }: User, { id }: Book) =>
  (await json<{ page: number }>(await api.get(`/api/books/${id}/progress`))).page

const seconds = (page: Page, count: number) => page.clock.runFor(count * 1000)
/** Scrolls until this page is at the top, as a user does. */
async function scrollTo(reader: Reader, number: number) {
  await reader.page.mouse.move(150, 350)
  await expect(async () => {
    const { y } = (await reader.sheet(number).boundingBox())!
    if (Math.abs(y) > 80) await reader.page.mouse.wheel(0, y - 60)
    expect(Math.abs((await reader.sheet(number).boundingBox())!.y)).toBeLessThanOrEqual(80)
  }).toPass()
  await reader.expectAt(number)
}
async function goHome(page: Page) {
  await page.goto('/')
  await expect(card(page)).toBeVisible()
}

test('pages that are read count, and pages that are passed by do not', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  const page = await openAs(user)
  await page.clock.install()
  const reader = await read(page, book)
  await reader.expectAt(1)
  await seconds(page, 21)
  await scrollTo(reader, 2)
  await seconds(page, 11)
  // Passed by, and then a look at the end.
  await page.keyboard.press('ArrowRight')
  await seconds(page, 2)
  await page.keyboard.press('ArrowRight')
  await reader.expectAt(4)
  await seconds(page, 2)
  await reader.goTo(6)
  await seconds(page, 8)
  // Back to what was read already.
  await reader.goTo(2)
  await seconds(page, 25)
  await expect.poll(() => storedPage(user, book)).toBe(2)

  await reader.showControls()
  await page.getByRole('link', { name: 'Kembali ke detail buku' }).click()
  await expect.poll(() => pagesToday(user)).toBe(2)
  await goHome(page)
  await expect(card(page)).toContainText('2 dari 20 halaman hari ini')
  await expect(card(page)).toContainText('Runtut 1 hari')

  // The same pages on another device are the same pages.
  const other = await openAs(user)
  await other.clock.install()
  const tablet = await read(other, book)
  await tablet.expectAt(2)
  await seconds(other, 21)
  await other.keyboard.press('ArrowRight')
  await tablet.expectAt(3)
  await seconds(other, 11)
  const sent = other.waitForResponse((response) => response.url().endsWith('/api/reading'))
  await other.goto('/')
  expect((await sent).status()).toBe(204)
  await expect(card(other)).toContainText('3 dari 20 halaman hari ini')
  expect(await pagesToday(user)).toBe(3)
})

test('what is read offline on several days arrives on those days', async ({
  openAs,
  newUser,
  newBook,
  read,
  problems,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  let page = await openAs(user)
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await goHome(page)
  await expect(card(page)).toContainText('0 dari 20 halaman hari ini')
  await stored(page)
  const context = page.context()
  await context.setOffline(true)
  await page.close()

  for (const daysAgo of [1, 0]) {
    page = await context.newPage()
    await page.clock.install({ time: Date.now() - daysAgo * DAY })
    const reader = await read(page, book)
    // Yesterday 1 and 2, today 2 once more and 3.
    await reader.expectAt(2 - daysAgo)
    await seconds(page, 21)
    await page.keyboard.press('ArrowRight')
    await reader.expectAt(3 - daysAgo)
    await seconds(page, 11)
    if (daysAgo) await page.close()
  }
  await goHome(page)
  await expect(badge(page)).toBeVisible()
  await expect(card(page)).toContainText('2 dari 20 halaman hari ini')
  await expect(card(page)).toContainText('Runtut 2 hari')
  expect((await achievements(user)).streak).toBe(0)

  await context.setOffline(false)
  await expect.poll(() => pagesToday(user)).toBe(2)
  await expect(badge(page)).toBeHidden()
  await expect(card(page)).toContainText('2 dari 20 halaman hari ini')
  await expect(card(page)).toContainText('Runtut 2 hari')
  expect((await achievements(user)).streak).toBe(2)
  await expect.poll(() => storedPage(user, book)).toBe(3)
  ignoreOffline(problems)
})

test('the card in one window follows what is read in another, and never goes back', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  const home = await openAs(user)
  await goHome(home)
  await expect(card(home)).toContainText('0 dari 20 halaman hari ini')
  await home.evaluate(() => {
    const seen: number[] = ((window as unknown as { seen: number[] }).seen = [0])
    new MutationObserver(() => {
      const [, count] = /(\d) dari 20 halaman hari ini/.exec(document.body.textContent) ?? []
      if (count && Number(count) !== seen.at(-1)) seen.push(Number(count))
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const page = await home.context().newPage()
  await page.clock.install()
  const reader = await read(page, book)
  await reader.expectAt(1)
  for (const number of [1, 2, 3]) {
    if (number > 1) await page.keyboard.press('ArrowRight')
    await reader.expectAt(number)
    await seconds(page, 21)
    await expect(card(home)).toContainText(`${number} dari 20 halaman hari ini`)
    // Until it is sent.
    await seconds(page, 60)
    await expect.poll(() => pagesToday(user)).toBe(number)
  }
  await expect(card(home)).toContainText('3 dari 20 halaman hari ini')
  await expect(card(home)).toContainText('Runtut 1 hari')
  expect(await home.evaluate(() => (window as unknown as { seen: number[] }).seen)).toEqual([0, 1, 2, 3])
})

test('what the server took just before the connection was lost still counts', async ({
  openAs,
  newUser,
  newBook,
  read,
  problems,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  let page = await openAs(user)
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await goHome(page)
  await expect(card(page)).toContainText('0 dari 20 halaman hari ini')
  await stored(page)
  const context = page.context()
  await context.route('**/api/achievements?*', (route) => route.abort('internetdisconnected'))
  await page.clock.install()
  const reader = await read(page, book)
  await reader.expectAt(1)
  await seconds(page, 21)
  await seconds(page, 60)
  await expect.poll(() => pagesToday(user)).toBe(1)
  await context.setOffline(true)
  await page.close()
  page = await context.newPage()
  await goHome(page)
  await expect(badge(page)).toBeVisible()
  await expect(card(page)).toContainText('1 dari 20 halaman hari ini')
  await expect(card(page)).toContainText('Runtut 1 hari')
  ignoreOffline(problems)
})

test('logging out warns about pages that could not be sent', async ({
  openAs,
  newUser,
  newBook,
  read,
  isMobile,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  const page = await openAs(user)
  let status = 429
  await page.route('**/api/reading', (route) =>
    status === 204 ? route.continue() : route.fulfill({ status, body: '' }),
  )
  await page.clock.install()
  const reader = await read(page, book)
  await reader.expectAt(1)
  await seconds(page, 21)
  // Within the app: a request that is sent while the page closes is not seen by `route`.
  await reader.showControls()
  await page.getByRole('link', { name: 'Kembali ke detail buku' }).click()
  await page.getByRole('link', { name: 'Beranda', exact: true }).first().click()
  await expect(card(page)).toContainText('1 dari 20 halaman hari ini')
  await menu(page, user.name, isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('1 perubahan yang belum terkirim')
  await question.getByRole('button', { name: 'Batal' }).click()
  await expect(question).toBeHidden()
  expect(await pagesToday(user)).toBe(0)

  status = 204
  await menu(page, user.name, isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await expect(page.getByRole('heading', { name: 'Masuk', level: 1 })).toBeVisible()
  const left = await page.evaluate(() => Object.keys(localStorage).filter((key) => /\.read\./.test(key)))
  expect(left).toEqual([])
})
