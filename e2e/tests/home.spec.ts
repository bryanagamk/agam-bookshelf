// The first page after signing in, and the menu of a phone (AB-059).
import type { Page } from '@playwright/test'
import { badge, menu, stored } from '../support/pwa.ts'
import { ignoreOffline } from '../support/guard.ts'
import { type Book, json, sample, unique, type User } from '../support/library.ts'
import { Reader } from '../support/reader.ts'
import { expect, test } from '../support/test.ts'

const part = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

/** `page` of the six that a sample has. */
async function readTo({ api }: User, { id }: Book, page: number, minutesAgo = 1) {
  const client_updated_at = new Date(Date.now() - minutesAgo * 60_000).toISOString()
  const data = { page, percentage: (page / 6) * 100, client_updated_at }
  await json(await api.put(`/api/books/${id}/progress`, { data }))
}

test('leads to what comes next, and follows what was read', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  isMobile,
}) => {
  const series = unique('Seri')
  const [first, second, other] = [await newBook(), await newBook(), await newBook()]
  for (const [index, { id }] of [first, second].entries())
    await json(await librarian.patch(`/api/books/${id}`, { data: { series, series_index: index + 1 } }))
  const user = await newUser()
  await readTo(user, first, 6, 5)
  await readTo(user, other, 2, 2)

  const page = await openAs(user)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Beranda', level: 1 })).toBeAttached()
  await expect(part(page, 'Lanjutkan membaca')).toContainText(other.title)
  await expect(part(page, 'Lanjutkan membaca')).toContainText('Halaman 2 dari 6')
  await expect(part(page, 'Lanjutkan seri')).toContainText('1 dari 2 buku selesai')
  await expect(part(page, 'Baru ditambahkan').getByRole('listitem').first()).toBeVisible()

  // Into the reader and back: the series is being read now.
  await part(page, 'Lanjutkan seri').getByRole('link', { name: `Mulai ${second.title}` }).click()
  const reader = new Reader(page, second, isMobile)
  await reader.expectAt(1)
  await reader.goTo(3)
  await reader.showControls()
  await page.getByRole('link', { name: 'Kembali', exact: true }).click()
  await expect(page).toHaveURL('/')
  await expect(part(page, 'Lanjutkan membaca').getByRole('heading', { level: 3 })).toHaveText(second.title)
  await expect(part(page, 'Lanjutkan seri')).toHaveCount(0)

  // To the page of a book, which is finished there, and back.
  await part(page, 'Lanjutkan membaca').getByRole('link', { name: second.title, exact: true }).click()
  await page.getByRole('button', { name: /^Status baca/ }).click()
  await page.getByRole('menuitemradio', { name: 'Selesai' }).click()
  await expect(page.getByRole('button', { name: /^Status baca/ })).toContainText('Selesai')
  await page.getByRole('main').getByRole('link', { name: 'Beranda', exact: true }).click()
  await expect(part(page, 'Lanjutkan membaca').getByRole('heading', { level: 3 })).toHaveText(other.title)
})

test('offers somebody new a book to start with', async ({ openAs, newUser, newBook }) => {
  await newBook()
  const page = await openAs(await newUser())
  await page.goto('/')
  await expect(part(page, 'Lanjutkan membaca')).toHaveCount(0)
  await expect(part(page, 'Lanjutkan seri')).toHaveCount(0)
  await part(page, 'Mulai membaca').getByRole('link', { name: /^Mulai membaca/ }).click()
  await expect(page).toHaveURL(/\/read\/\d+$/)
})

test('has the books of the device without internet, however that comes about', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const [book, away] = [await newBook(), await newBook()]
  const user = await newUser()
  await readTo(user, book, 3)
  let page = await openAs(user)
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await page.goto('/')
  await expect(part(page, 'Baru ditambahkan')).toBeVisible()
  await stored(page)
  const context = page.context()

  const expectOffline = async () => {
    await expect(badge(page)).toBeVisible()
    await expect(part(page, 'Lanjutkan membaca')).toContainText('Halaman 3 dari 6')
    await expect(part(page, 'Buku offline').getByRole('listitem')).toHaveCount(1)
    await expect(part(page, 'Baru ditambahkan')).toHaveCount(0)
    await expect(page.getByText(away.title)).toHaveCount(0)
  }
  // While it is open.
  await context.setOffline(true)
  await expectOffline()
  await context.setOffline(false)
  await expect(part(page, 'Baru ditambahkan')).toBeVisible()
  // Opened like that.
  await context.setOffline(true)
  await page.close()
  page = await context.newPage()
  await page.goto('/')
  await expectOffline()
  await part(page, 'Lanjutkan membaca').getByRole('link', { name: /^Lanjutkan/ }).click()
  await new Reader(page, book, isMobile).expectAt(3)
  ignoreOffline(problems)
})

test('the menu of a phone has five items at most, and the account has the rest', async ({
  openAs,
  newUser,
  isMobile,
}) => {
  test.skip(!isMobile, 'the sidebar has them all')
  for (const [role, labels] of [
    ['reader', ['Beranda', 'Katalog', 'Rak', 'Anotasi']],
    ['admin', ['Beranda', 'Katalog', 'Rak', 'Anotasi', 'Unggah']],
  ] as const) {
    const user = await newUser(role)
    const page = await openAs(user)
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/')
    const items = page.getByRole('navigation', { name: 'Navigasi utama' }).getByRole('link')
    await expect(items).toHaveText([...labels])
    for (const item of await items.all()) {
      const { width, height } = (await item.boundingBox())!
      expect(Math.min(width, height)).toBeGreaterThanOrEqual(44)
    }
    await menu(page, user.name, isMobile)
    await expect(page.getByRole('menuitem', { name: 'Keluar' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Kelola' })).toHaveCount(role === 'admin' ? 1 : 0)
    await page.getByRole('menuitem', { name: 'Profil' }).click()
    await expect(page.getByRole('heading', { name: 'Profil', level: 1 })).toBeVisible()
    if (role === 'reader') continue
    await menu(page, user.name, isMobile)
    await page.getByRole('menuitem', { name: 'Kelola' }).click()
    await expect(page.getByRole('main').getByRole('link', { name: /^Pengguna/ })).toBeVisible()
  }
})

test('has room for the finger and for the outline of the focus', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  isMobile,
}) => {
  const series = unique('Seri')
  const [first, second, other] = [await newBook(), await newBook(), await newBook()]
  for (const [index, { id }] of [first, second].entries())
    await json(await librarian.patch(`/api/books/${id}`, { data: { series, series_index: index + 1 } }))
  const user = await newUser()
  await readTo(user, first, 6, 5)
  await readTo(user, other, 2, 2)
  const page = await openAs(user)
  await page.goto('/')
  await expect(part(page, 'Baru ditambahkan')).toBeVisible()
  for (const [name, title] of [
    ['Lanjutkan membaca', other.title],
    ['Lanjutkan seri', second.title],
  ]) {
    const link = part(page, name).getByRole('link', { name: title, exact: true })
    // From where a tap still reaches the link, straight up and down.
    const height = await link.evaluate((element) => {
      element.scrollIntoView({ block: 'center' })
      const { left, top } = element.getBoundingClientRect()
      const reaches = (y: number) => element.contains(document.elementFromPoint(left + 20, y))
      let [from, to] = [top + 10, top + 10]
      while (reaches(from - 1)) from--
      while (reaches(to + 1)) to++
      return to - from
    })
    expect(height, name).toBeGreaterThanOrEqual(43) // whole pixels within 44
  }
  if (!isMobile) return
  for (const name of ['Seri buku', 'Baru ditambahkan']) {
    const room = await part(page, name)
      .getByRole('list')
      .evaluate((list) => list.querySelector('a')!.getBoundingClientRect().top - list.getBoundingClientRect().top)
    expect(room, name).toBeGreaterThanOrEqual(6) // its distance and its width
  }
})

test('stays within a narrow screen, also with long names and large letters', async ({
  openAs,
  newUser,
  newBook,
  librarian,
}) => {
  const long = 'Pertanggungjawabannya'.repeat(4)
  const [first, second] = [await newBook(), await newBook(sample(`${unique('Panjang')}${long}`))]
  const series = `${unique('Seri')}${long}`
  for (const [index, { id }] of [first, second].entries())
    await json(
      await librarian.patch(`/api/books/${id}`, {
        data: { series, series_index: index + 1, authors: [long] },
      }),
    )
  const user = await newUser()
  await readTo(user, first, 6)
  const page = await openAs(user)
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  await expect(part(page, 'Lanjutkan seri')).toContainText(series)
  await expect(part(page, 'Baru ditambahkan')).toBeVisible()
  for (const size of ['100%', '150%']) {
    const beyond = await page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize
      const { scrollWidth, clientWidth } = document.documentElement
      return scrollWidth - clientWidth
    }, size)
    expect(beyond, `beyond the edge at ${size}`).toBeLessThanOrEqual(0)
  }
})
