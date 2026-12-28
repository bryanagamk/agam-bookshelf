// What is celebrated on the first page, and that it happens once (AB-060, §5.8 of
// docs/rancangan-pencapaian.md).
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
async function readTo({ api }: User, { id }: Book, page: number, status?: 'finished') {
  const client_updated_at = new Date(Date.now() - 60_000).toISOString()
  const data = { page, percentage: (page / 6) * 100, client_updated_at, ...(status && { status }) }
  await json(await api.put(`/api/books/${id}/progress`, { data }))
}
const setGoal = async ({ api }: User, goal: number) =>
  expect((await api.patch('/api/achievements', { data: { goal } })).status()).toBe(204)
const achievements = async ({ api }: User) =>
  json<{ goal_celebrated: boolean; finished: object | null }>(
    await api.get(`/api/achievements?today=${dayAgo(0)}`),
  )
const isTold = async (user: User) => (await achievements(user)).goal_celebrated

const card = (page: Page) => page.getByRole('region', { name: 'Pencapaian', exact: true })
const reached = (page: Page) => page.getByRole('dialog', { name: 'Target hari ini tercapai' })
const finished = (page: Page) => page.getByRole('dialog', { name: 'Buku selesai' })

/** Opens the first page, and waits until everything that it asks the server is answered. */
async function goHome(page: Page) {
  const answer = page.waitForResponse(/\/api\/achievements\?/)
  await page.goto('/')
  await answer
  await page.waitForLoadState('networkidle')
}
/** Nothing comes any more: a dialog would hide the card from this. */
async function expectNone(page: Page) {
  await expect(card(page)).toBeVisible()
  // Longer than loading and showing it takes; nothing on the page tells that it will not come.
  await page.waitForTimeout(700)
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('the goal that is reached while reading is celebrated after it, and once', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  await setGoal(user, 5)
  await record(user, book, [1, 2, 3, 4])
  await readTo(user, book, 5)
  const page = await openAs(user)
  await page.clock.install()
  const reader = await read(page, book)
  await reader.expectAt(5)
  const focused = await page.evaluate(() => document.activeElement?.outerHTML)
  await page.clock.runFor(21_000)
  await page.clock.runFor(65_000) // sent meanwhile
  await expect.poll(async () => (await json<{ pages_today: number }>(
    await user.api.get(`/api/achievements?today=${dayAgo(0)}`))).pages_today).toBe(5)
  // Nothing of it above the book.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.evaluate(() => document.activeElement?.outerHTML)).toBe(focused)
  expect(await isTold(user)).toBe(false)

  await page.clock.resume()
  await page.goto('/')
  const next = reached(page).getByRole('link', { name: 'Lanjut dari halaman 5' })
  await expect(next).toBeFocused()
  await expect(reached(page)).toHaveAccessibleDescription(/5 dari 5 halaman hari ini.*Runtut 1 hari/)
  await expect(reached(page).getByRole('listitem')).toHaveCount(7)
  // The keyboard stays inside, and Escape gives the page back.
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    expect(await reached(page).evaluate((it) => it.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(reached(page)).toHaveCount(0)
  await expect(page.locator('#main')).toBeFocused()
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await expect.poll(() => isTold(user)).toBe(true)

  await page.reload()
  await expectNone(page)
  const other = await openAs(user)
  await goHome(other)
  await expectNone(other)
})

test('one of two tabs celebrates, and its button leads back into the book', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  await setGoal(user, 5)
  await record(user, book, [1, 2, 3, 4, 5])
  await readTo(user, book, 5)
  const page = await openAs(user)
  // Both have been answered before one of them can tell the server.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.context().route('**/api/achievements', async (route) => {
    if (route.request().method() === 'PATCH') await held
    await route.continue()
  })
  const tabs = [page, await page.context().newPage()]
  await Promise.all(tabs.map((tab) => tab.goto('/')))
  const count = async () =>
    (await Promise.all(tabs.map((tab) => reached(tab).count()))).reduce((a, b) => a + b)
  await expect.poll(count).toBe(1)
  await page.waitForTimeout(700)
  expect(await count()).toBe(1)
  // Reloading before the server knows does not bring it back either.
  for (const tab of tabs) {
    if (await reached(tab).count()) {
      await reached(tab).getByRole('link', { name: 'Lanjut dari halaman 5' }).click()
      await expect(tab).toHaveURL(new RegExp(`/read/${book.id}`))
      await tab.goto('/')
    } else await tab.reload()
    await expectNone(tab)
  }
  release()
  await expect.poll(() => isTold(user)).toBe(true)
})

test('what is reached offline is celebrated there, and not again when connected', async ({
  openAs,
  newUser,
  newBook,
  read,
  problems,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  await setGoal(user, 5)
  await record(user, book, [1, 2, 3, 4])
  await readTo(user, book, 5)
  let page = await openAs(user)
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await goHome(page)
  await expect(card(page)).toContainText('4 dari 5 halaman hari ini')
  await stored(page)
  const context = page.context()
  await context.setOffline(true)
  await page.close()
  page = await context.newPage()
  await page.clock.install()
  const reader = await read(page, book)
  await reader.expectAt(5)
  await page.clock.runFor(21_000)
  await page.clock.resume()
  await page.goto('/')
  await expect(reached(page)).toBeVisible()
  await reached(page).getByRole('button', { name: 'Cukup untuk hari ini' }).click()
  await page.reload()
  await expect(badge(page)).toBeVisible()
  await expectNone(page)
  expect(await isTold(user)).toBe(false)

  await context.setOffline(false)
  await expect(badge(page)).toBeHidden()
  await expect.poll(() => isTold(user)).toBe(true)
  await expectNone(page)
  await page.reload()
  await expectNone(page)
  const other = await openAs(user)
  await goHome(other)
  await expectNone(other)
  ignoreOffline(problems)
})

test('a mark that does not arrive does not repeat the celebration', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const [book, user] = [await newBook(), await newUser()]
  await setGoal(user, 5)
  await record(user, book, [1, 2, 3, 4, 5])
  const page = await openAs(user)
  let tries = 0
  await page.route('**/api/achievements', (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    tries++
    return route.fulfill({ status: 429, body: '' })
  })
  // As from another page, where the focus then is on all of the page: closing does not scroll it.
  await page.goto('/shelves')
  const menu = page.getByRole('navigation', { name: 'Navigasi utama' })
  await menu.getByRole('link', { name: 'Beranda' }).click()
  await reached(page).getByRole('button', { name: 'Cukup untuk hari ini' }).click()
  await expect(page.locator('#main')).toBeFocused()
  expect(await page.evaluate(() => scrollY)).toBe(0)
  for (let visit = 0; visit < 2; visit++) {
    await goHome(page)
    await expectNone(page)
  }
  expect(tries).toBeGreaterThan(1)
  expect(tries).toBeLessThan(10)
  await page.unroute('**/api/achievements')
  await goHome(page)
  await expectNone(page)
  await expect.poll(() => isTold(user)).toBe(true)
})

test('lowering the goal, or reading that arrives late, is not celebrated', async ({
  openAs,
  newUser,
  newBook,
}) => {
  const [book, late] = [await newBook(), await newBook()]
  const user = await newUser()
  await record(user, book, [1, 2])
  const page = await openAs(user)
  await page.goto('/achievements')
  await page.getByRole('button', { name: 'Ubah target harian' }).click()
  // Meanwhile on another device, which this page does not know.
  await record(user, book, [1, 2, 3, 4, 5, 6])
  await record(user, late, [1, 2, 3, 4, 5, 6], 1)
  await page.getByRole('radio', { name: '5', exact: true }).click()
  await page.getByRole('button', { name: 'Simpan target' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.getByRole('main').getByRole('link', { name: 'Beranda', exact: true }).click()
  await expect(card(page)).toContainText('Target hari ini tercapai')
  await expectNone(page)

  // Finished more than a week ago, known only now.
  const reader = await newUser()
  await setGoal(reader, 5)
  await record(reader, late, [1, 2, 3, 4, 5, 6], 9)
  await readTo(reader, late, 6)
  const other = await openAs(reader)
  await goHome(other)
  await expectNone(other)
})

test('a book that is finished leads to the next one, and the goal waits for the next visit', async ({
  openAs,
  newUser,
  newBook,
  librarian,
}) => {
  const [first, second, marked] = [await newBook(), await newBook(), await newBook()]
  const series = unique('Seri')
  for (const [index, { id }] of [first, second].entries())
    await json(
      await librarian.patch(`/api/books/${id}`, { data: { series, series_index: index + 1 } }),
    )
  const user = await newUser()
  // Only marked, not read here.
  await readTo(user, marked, 1, 'finished')
  const page = await openAs(user)
  await goHome(page)
  await expectNone(page)

  await setGoal(user, 5)
  await record(user, first, [1, 2, 3], 2)
  await record(user, first, [2, 3, 4, 5, 6])
  await readTo(user, first, 6)
  await page.goto('/')
  await expect(finished(page)).toHaveAccessibleDescription(`${first.title} 6 halaman dalam 3 hari`)
  await expect(finished(page)).toContainText(`Berikutnya di seri ini${second.title}${series} #2`)
  await expect(finished(page).getByRole('link', { name: 'Mulai buku #2' })).toBeFocused()
  await finished(page).getByRole('button', { name: 'Nanti saja' }).click()
  await expectNone(page)
  await expect.poll(async () => (await achievements(user)).finished).toBeNull()
  await page.reload()
  await reached(page).getByRole('button', { name: 'Cukup untuk hari ini' }).click()

  // The last of its series.
  await record(user, second, [1, 2, 3, 4, 5, 6])
  await readTo(user, second, 6)
  await page.goto('/')
  await expect(finished(page)).toContainText('6 halaman dalam 1 hari')
  await expect(finished(page)).not.toContainText('Berikutnya')
  await expect(finished(page).getByRole('link')).toHaveCount(0)
  const close = finished(page).getByRole('button', { name: 'Tutup' }).first()
  await expect(close).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(finished(page)).toHaveCount(0)
  await expect.poll(async () => (await achievements(user)).finished).toBeNull()
  const other = await openAs(user)
  await goHome(other)
  await expectNone(other)
})

test('fits a narrow screen, and moves only for those who want that', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  browser,
}) => {
  const long = 'Pertanggungjawabannya'.repeat(3)
  const [first, second] = [await newBook(), await newBook()]
  const series = unique('Seri')
  for (const [index, { id }] of [first, second].entries())
    await json(
      await librarian.patch(`/api/books/${id}`, {
        data: { series, series_index: index + 1, title: `${unique('Panjang')}${long}` },
      }),
    )
  const user = await newUser()
  await setGoal(user, 5)
  await record(user, first, [1, 2, 3, 4, 5, 6])
  await readTo(user, first, 6)
  await readTo(user, second, 1)
  const page = await openAs(user)
  await page.setViewportSize({ width: 320, height: 568 })
  /** How far it is scrolled, and whether it could be. */
  const scrolled = (dialog: ReturnType<typeof reached>) =>
    dialog.evaluate((it) => {
      const parts = [it, ...it.querySelectorAll('div')]
      return [
        Math.max(...parts.map((at) => at.scrollTop)),
        parts.some((at) => at.scrollHeight > at.clientHeight + 1 && getComputedStyle(at).overflowY === 'auto'),
      ]
    })
  const check = async (dialog: typeof reached, action: RegExp) => {
    await page.goto('/')
    await expect(dialog(page)).toBeVisible()
    // It is read from the top, although the button with the focus is below.
    await expect(dialog(page).getByRole('link', { name: action })).toBeFocused()
    expect(await scrolled(dialog(page)), `${action} opens at the top`).toEqual([0, true])
    for (const size of ['100%', '150%', '200%']) {
      await page.evaluate((size) => (document.documentElement.style.fontSize = size), size)
      const beyond = await dialog(page).evaluate((it) =>
        Math.max(...[it, ...it.querySelectorAll('div')].map((at) => at.scrollWidth - at.clientWidth)),
      )
      expect(beyond, `${action} at ${size}`).toBeLessThanOrEqual(0)
      for (const button of await dialog(page).getByRole('link').or(dialog(page).getByRole('button')).all()) {
        await button.scrollIntoViewIfNeeded()
        // Not 1: with large letters it can lie between two pixels.
        await expect(button).toBeInViewport({ ratio: 0.99 })
      }
    }
    await expect(dialog(page).getByRole('link', { name: action })).toBeVisible()
  }
  await check(finished, /^Lanjutkan buku #2$/)
  await expect.poll(async () => (await achievements(user)).finished).toBeNull()
  await check(reached, /^Lanjut dari halaman 1$/)
  const moving = () =>
    reached(page).evaluate((it) => it.getAnimations({ subtree: true }).map((a) => (a as CSSAnimation).animationName))
  expect((await moving()).filter((name) => name?.startsWith('agam-'))).toEqual([])

  const eager = await newUser()
  await setGoal(eager, 5)
  await record(eager, first, [1, 2, 3, 4, 5])
  const context = await browser.newContext({
    storageState: await eager.api.storageState(),
    reducedMotion: 'no-preference',
    viewport: { width: 1024, height: 360 },
  })
  const lively = await context.newPage()
  await lively.goto('/')
  await expect(reached(lively)).toBeVisible()
  // Also the dialog of a wide and low screen.
  await expect(reached(lively).getByRole('button', { name: 'Cukup untuk hari ini' })).toBeFocused()
  expect(await scrolled(reached(lively))).toEqual([0, true])
  const burst = lively.locator('.agam-burst path').first()
  expect(await burst.evaluate((it) => getComputedStyle(it).animationName)).toBe('agam-burst')
  await context.close()
})
