// Books that only their uploader and the admins can see (AB-055), with four accounts. That this holds
// for every operation of the API: internal/server/private_books_test.go.
import { readFileSync } from 'node:fs'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { type Book, json, sample, type Sample, unique, upload, type User } from '../support/library.ts'
import { stored } from '../support/pwa.ts'
import { Reader } from '../support/reader.ts'
import { expect, test } from '../support/test.ts'

const COVER = readFileSync(new URL('../fixtures/blue.jpg', import.meta.url))
const MISSING = 999_999_999

const file = ({ pdf }: Sample, name: string) => ({ name, mimeType: 'application/pdf', buffer: pdf })
const everybody = (page: Page) => page.getByRole('radio', { name: 'Semua pembaca' })
const onlyMe = (page: Page) => page.getByRole('radio', { name: 'Hanya saya saja' })
const uploads = (page: Page) =>
  page.getByRole('list', { name: 'Daftar unggahan' }).getByRole('listitem')
const catalog = (page: Page) => page.getByRole('list', { name: 'Buku', exact: true })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1 })
const NOT_FOUND = 'Buku tidak ditemukan'

interface Marks {
  highlights: { quote: string; note: { body: string } | null }[]
}

/** The same answer as for a book that never existed. */
async function expectMissing(api: APIRequestContext, id: number) {
  for (const path of ['', '/file', '/cover', '/progress', '/annotations', '/reviews']) {
    const [hidden, missing] = [
      await api.get(`/api/books/${id}${path}`, { maxRedirects: 0 }),
      await api.get(`/api/books/${MISSING}${path}`, { maxRedirects: 0 }),
    ]
    expect(hidden.status(), path).toBe(404)
    expect(await hidden.text(), path).toBe(await missing.text())
  }
}

/** What was read is accepted for any book, with nothing that tells whether it is there. */
async function expectReadingAccepted(api: APIRequestContext, id: number) {
  const day = new Date().toISOString().slice(0, 10)
  for (const [page, status] of [
    [1, 204],
    [99_999, 204], // beyond the end of the book
    [100_001, 422],
  ]) {
    const [hidden, missing] = [
      await api.post('/api/reading', { data: { book_id: id, day, pages: [page] } }),
      await api.post('/api/reading', { data: { book_id: MISSING, day, pages: [page] } }),
    ]
    expect(hidden.status(), `page ${page}`).toBe(status)
    expect(missing.status(), `page ${page}`).toBe(status)
    expect(await hidden.text(), `page ${page}`).toBe(await missing.text())
  }
}

async function searchFor(page: Page, book: Sample) {
  await page.goto(`/catalog?q=${book.title.split(' ')[1]}`)
}

async function setAccess(page: Page, book: Book, choice: (page: Page) => Locator, says: RegExp) {
  await page.goto(`/books/${book.id}/edit`)
  await choice(page).check()
  await expect(page.getByText(says)).toBeVisible()
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(page.getByText('Perubahan disimpan')).toBeVisible()
}

test('a book uploaded for "only me and the admins" is never seen by anybody else', async ({
  openAs,
  newUser,
}) => {
  const [uploader, other, reader, admin] = [
    await newUser('contributor'),
    await newUser('contributor'),
    await newUser('reader'),
    await newUser('admin'),
  ]
  const [open, secret] = [sample(), sample()]
  const page = await openAs(uploader)
  await page.goto('/admin/upload')
  await expect(everybody(page)).toBeChecked()
  await page.getByLabel('Pilih PDF').setInputFiles(file(open, 'terbuka.pdf'))
  await expect(uploads(page).filter({ hasText: open.title })).toContainText('Ditambahkan')
  await onlyMe(page).check()
  // The choice is in the first request about the file, so there is no moment without it.
  const [request] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/uploads')),
    page.getByLabel('Pilih PDF').setInputFiles(file(secret, 'rahasia.pdf')),
  ])
  expect(request.postDataJSON()).toMatchObject({ filename: 'rahasia.pdf', is_private: true })
  const row = uploads(page).filter({ hasText: secret.title })
  await expect(row).toContainText('Ditambahkan')
  await expect(row).toContainText('Privat')
  await expect(uploads(page).filter({ hasText: open.title })).not.toContainText('Privat')

  await row.getByRole('link').click()
  await expect(heading(page, secret.title)).toBeVisible()
  const id = Number(new URL(page.url()).pathname.split('/').at(-1))
  await expect(page.getByText('Hanya terlihat oleh Anda dan admin')).toBeVisible()
  const author = unique('Penulis')
  const tag = unique('tag')
  const series = unique('Seri')
  await json(await uploader.api.patch(`/api/books/${id}`, { data: { authors: [author], tags: [tag], series } }))
  await searchFor(page, secret)
  await expect(catalog(page).getByRole('listitem')).toContainText('Privat')
  await page.goto(`/catalog?series=${series}`)
  await expect(page.getByText('0 dari 1 buku selesai')).toBeVisible()

  for (const user of [other, reader]) {
    await expectMissing(user.api, id)
    await expectReadingAccepted(user.api, id)
    for (const path of [`authors?q=${author}`, `tags?q=${tag}`, `series?q=${series}`, `books?q=${author}`]) {
      const { items } = await json<{ items: unknown[] }>(await user.api.get(`/api/${path}`))
      expect(items, path).toEqual([])
    }
    const theirs = await openAs(user)
    // Not even with a link to it.
    await theirs.goto(`/catalog?series=${series}`)
    await expect(theirs.getByRole('heading', { name: 'Tidak ada buku yang cocok' })).toBeVisible()
    await expect(theirs.getByText(/dari \d+ buku selesai/)).toHaveCount(0)
    await searchFor(theirs, open)
    await expect(catalog(theirs).getByRole('listitem')).toHaveCount(1)
    await expect(catalog(theirs)).not.toContainText('Privat')
    await searchFor(theirs, secret)
    await expect(theirs.getByText(/Tidak ada buku/).first()).toBeVisible()
    // Readers cannot open the edit page of any book.
    const edit = user === other ? [`/books/${id}/edit`] : []
    for (const path of [`/books/${id}`, `/read/${id}`, ...edit]) {
      await theirs.goto(path)
      await expect(theirs.getByRole('heading', { name: NOT_FOUND }), path).toBeVisible()
    }
    await expect(theirs.getByText(secret.title)).toHaveCount(0)
  }

  // Who sees the book is told where it ends.
  const beyond = { book_id: id, day: new Date().toISOString().slice(0, 10), pages: [99_999] }
  for (const user of [uploader, admin]) {
    const answer = await user.api.post('/api/reading', { data: beyond })
    expect(answer.status()).toBe(422)
    expect(await answer.text()).toContain('harus antara 1 dan')
  }

  const office = await openAs(admin)
  await searchFor(office, secret)
  await expect(catalog(office).getByRole('listitem')).toContainText('Privat')
  await catalog(office).getByRole('link', { name: secret.title }).click()
  await expect(office.getByText('Hanya terlihat oleh pengunggahnya dan admin')).toBeVisible()
  await office.goto('/admin/books')
  await expect(office.getByRole('row').filter({ hasText: secret.title })).toContainText('Privat')
})

test('a private book in a series is not counted for others, and its cover is not in the pile', async ({
  newUser,
}) => {
  const [uploader, reader, admin] = [await newUser('contributor'), await newUser('reader'), await newUser('admin')]
  const series = unique('Seri')
  const secret = await upload(uploader.api, sample(), COVER, true)
  const [first, last] = [await upload(uploader.api, sample(), COVER), await upload(uploader.api, sample())]
  for (const [series_index, { id }] of [first, secret, last].entries())
    await json(await uploader.api.patch(`/api/books/${id}`, { data: { series, series_index } }))

  interface Pile {
    name: string
    book_count: number
    finished_count: number
    first_books: { id: number }[]
  }
  type Started = Omit<Pile, 'first_books'> & { next_book: { id: number } }
  for (const [user, inside] of [
    [reader, [first, last]],
    [uploader, [first, secret, last]],
    [admin, [first, secret, last]],
  ] as const) {
    const done = { status: 'finished', client_updated_at: new Date().toISOString() }
    await json(await user.api.put(`/api/books/${first.id}/progress`, { data: done }))
    const { items: piles } = await json<{ items: Pile[] }>(await user.api.get(`/api/series?q=${series}`))
    const counts = { name: series, book_count: inside.length, finished_count: 1 }
    expect(piles).toEqual([expect.objectContaining(counts)])
    expect(piles[0].first_books.map(({ id }) => id)).toEqual(inside.map(({ id }) => id))
    const { items: started } = await json<{ items: Started[] }>(await user.api.get('/api/series/continue'))
    expect(started).toEqual([expect.objectContaining(counts)])
    expect(started[0].next_book.id).toBe(inside[1].id)

    // The celebration of the first book names the same next one.
    const today = new Date().toISOString().slice(0, 10)
    const data = { book_id: first.id, day: today, pages: [1, 2, 3, 4, 5, 6] }
    expect((await user.api.post('/api/reading', { data })).status()).toBe(204)
    const achievements = await user.api.get(`/api/achievements?today=${today}`)
    const { finished } = await json<{ finished: { book: Book; next_in_series: Book } }>(achievements)
    expect([finished.book.id, finished.next_in_series.id]).toEqual([first.id, inside[1].id])
    expect((await achievements.text()).includes(secret.title)).toBe(user !== reader)

    // Marking it says the same for any book.
    for (const celebrated_book_id of [secret.id, MISSING, first.id]) {
      const mark = await user.api.patch('/api/achievements', { data: { celebrated_book_id } })
      expect([mark.status(), await mark.text()]).toEqual([204, ''])
    }
    const after = await user.api.get(`/api/achievements?today=${today}`)
    expect((await json<{ finished: unknown }>(after)).finished).toBeNull()
  }
})

test('somebody else who uploads the same file learns nothing about the private book', async ({
  openAs,
  newUser,
}) => {
  const [uploader, other, admin] = [
    await newUser('contributor', unique('Pemilik')),
    await newUser('contributor'),
    await newUser('admin'),
  ]
  const book = await upload(uploader.api, sample(), undefined, true)
  const page = await openAs(other)
  await page.goto('/admin/upload')
  await page.getByLabel('Pilih PDF').setInputFiles(file(book, 'temuan.pdf'))
  const row = uploads(page)
  await expect(row).toContainText('sudah ada di perpustakaan, tetapi tidak bisa ditampilkan')
  await expect(row).toContainText('Hubungi admin')
  await expect(row).not.toContainText(book.title)
  await expect(row).not.toContainText(uploader.name)
  await expect(row.getByRole('link')).toHaveCount(0)
  await expect(row.getByRole('button', { name: /Coba lagi/ })).toHaveCount(0)
  await expectMissing(other.api, book.id)

  // Whoever may see it is told which book it is.
  for (const user of [uploader, admin]) {
    const theirs = await openAs(user)
    await theirs.goto('/admin/upload')
    await theirs.getByLabel('Pilih PDF').setInputFiles(file(book, 'temuan.pdf'))
    await expect(uploads(theirs)).toContainText(book.title)
    await expect(uploads(theirs)).toContainText('Sudah ada di perpustakaan')
    await expect(uploads(theirs)).toContainText('Privat')
  }
})

test('a book made private leaves everybody else at once, and comes back with all that was theirs', async ({
  openAs,
  newUser,
  isMobile,
  problems,
}) => {
  const [uploader, other, reader, admin] = [
    await newUser('contributor'),
    await newUser('contributor'),
    await newUser('reader'),
    await newUser('admin'),
  ]
  const book = await upload(uploader.api, sample())
  const position = { page: 4, percentage: 60, client_updated_at: '2026-01-02T03:04:05Z' }
  await json(await reader.api.put(`/api/books/${book.id}/progress`, { data: position }))
  const quote = unique('kutipan')
  const mark = { book_id: book.id, page: 1, quote, rects: [[0.2, 0.3, 0.5, 0.03]], is_public: true }
  await json(await reader.api.post('/api/highlights', { data: mark }))
  const shelf = await json<{ id: number }>(
    await reader.api.post('/api/shelves', { data: { name: unique('Rak'), is_public: true } }),
  )
  expect((await reader.api.post(`/api/shelves/${shelf.id}/books/${book.id}`)).ok()).toBe(true)
  const countFor = async (user: User) =>
    (await json<{ book_count: number }>(await user.api.get(`/api/shelves/${shelf.id}`))).book_count
  const quotesOf = async (user: User) => {
    const answer = await json<Marks>(await user.api.get(`/api/books/${book.id}/annotations`))
    return answer.highlights.map((highlight) => highlight.quote)
  }

  // On the device of the reader, who writes a note while there is no internet.
  const device = await openAs(reader)
  await device.goto(`/books/${book.id}`)
  await device.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(device.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await stored(device)
  const deviceShelf = device.getByRole('region', { name: 'Di perangkat ini' })
  await device.goto('/shelves')
  await expect(deviceShelf).toContainText('1 buku')
  await device.context().setOffline(true)
  await device.goto(`/read/${book.id}`)
  const reading = new Reader(device, book, isMobile)
  await reading.expectAt(4)
  await reading.select(4, 2, 5)
  await reading.selectionBar.getByRole('button', { name: 'Catatan' }).click()
  await device.getByRole('textbox', { name: 'Isi catatan' }).fill('Ditulis di kereta')
  await device.getByRole('button', { name: 'Simpan', exact: true }).click()
  await expect(device.getByRole('textbox', { name: 'Isi catatan' })).toBeHidden()
  await device.goto('/')

  const page = await openAs(uploader)
  await setAccess(page, book, onlyMe, /langsung hilang dari katalog/)
  await page.goto(`/books/${book.id}`)
  await expect(page.getByText('Hanya terlihat oleh Anda dan admin')).toBeVisible()
  for (const user of [other, reader]) {
    await expectMissing(user.api, book.id)
    await expectReadingAccepted(user.api, book.id)
    expect(await countFor(user)).toBe(0)
  }
  expect((await admin.api.get(`/api/books/${book.id}`)).ok()).toBe(true)
  expect(await countFor(admin)).toBe(1)

  await device.context().setOffline(false)
  await expect(
    device.getByText(`“${book.title}” tidak lagi tersedia di perpustakaan`).first(),
  ).toBeAttached()
  await device.goto(`/read/${book.id}`)
  await expect(device.getByRole('heading', { name: NOT_FOUND })).toBeVisible()
  // Nor on the shelf that the app makes of what is on the device.
  await device.goto('/shelves/offline')
  await expect(device.getByText('Belum ada buku offline')).toBeVisible()
  await device.goto('/shelves')
  await expect(device.getByRole('region', { name: 'Rak saya' })).toBeVisible()
  await expect(deviceShelf).toHaveCount(0)
  await device.goto('/profile')
  const kept = device.getByRole('region', { name: 'Buku offline' })
  await expect(kept).toContainText('Tidak ada buku yang tersimpan di perangkat ini')
  await expect(kept.getByRole('button', { name: 'Salin tulisan' })).toBeVisible()

  await setAccess(page, book, everybody, /semua pembaca langsung bisa menemukan/)
  await page.goto(`/books/${book.id}`)
  await expect(heading(page, book.title)).toBeVisible()
  await expect(page.getByText('Privat', { exact: true })).toHaveCount(0)
  expect(await countFor(other)).toBe(1)
  const progress = await reader.api.get(`/api/books/${book.id}/progress`)
  expect(await json(progress)).toMatchObject({ page: 4, percentage: 60 })
  expect(await quotesOf(reader)).toContain(quote)

  // What was written without internet arrives after all.
  await device.reload()
  await expect(device.getByRole('button', { name: 'Salin tulisan' })).toHaveCount(0)
  // The highlight first, and its note in a request after that.
  await expect
    .poll(async () => (await json<Marks>(await reader.api.get(`/api/books/${book.id}/annotations`))).highlights)
    .toEqual([
      expect.objectContaining({ quote, note: null }),
      expect.objectContaining({
        quote: reading.quote(4, 2, 5),
        note: expect.objectContaining({ body: 'Ditulis di kereta' }),
      }),
    ])
  ignoreOffline(problems)
})

test('the marks "Privat" and "Offline" do not cover each other', async ({ openAs, newUser }) => {
  const uploader = await newUser('contributor')
  const book = await upload(uploader.api, sample(), COVER, true)
  const page = await openAs(uploader)
  await page.goto(`/books/${book.id}`)
  await page.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(page.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()

  const expectApart = async (item: Locator, where: string) => {
    const isPrivate = item.getByText('Privat', { exact: true })
    const isOffline = item.getByText('Offline', { exact: true })
    await expect(isPrivate).toBeVisible()
    await expect(isOffline).toBeVisible()
    const [a, b] = [(await isPrivate.boundingBox())!, (await isOffline.boundingBox())!]
    const apart =
      a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
    expect(apart, `${where}: ${JSON.stringify([a, b])}`).toBe(true)
  }
  for (const view of ['Sampul', 'Daftar']) {
    await searchFor(page, book)
    await page.getByRole('button', { name: /^Tampilan dan/ }).click()
    await page.getByRole('radio', { name: view }).click()
    await page.keyboard.press('Escape')
    await expectApart(catalog(page).getByRole('listitem'), view)
    await page.goto('/shelves/offline')
    await expectApart(catalog(page).getByRole('listitem'), `Rak Offline, ${view}`)
  }

  // The large book of "Lanjutkan membaca".
  const position = { page: 2, percentage: 30, client_updated_at: new Date().toISOString() }
  await json(await uploader.api.put(`/api/books/${book.id}/progress`, { data: position }))
  await page.goto('/')
  await expectApart(page.getByRole('region', { name: 'Lanjutkan membaca' }), 'Lanjutkan membaca')
})

/**
 * How far the mark and the first line of `text` stick out above or below what cuts them off, whether
 * they stand side by side, and how much what cuts off is higher than one line. In pixels.
 * Safari on an iPhone cuts off more than Chromium when the mark makes the line higher, which cannot be
 * measured here. So the mark has to be outside of what cuts off: `isMarkInside`.
 * `covered`: the other texts and controls of `item` that the visible part of the mark lies on.
 */
const besideMark = (item: Locator, text: string) =>
  item.evaluate((element, wanted) => {
    const range = document.createRange()
    /** The visible one: small covers have the title too, but hidden. */
    const textNode = (value: string) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        range.selectNodeContents(walker.currentNode)
        if (walker.currentNode.nodeValue!.trim() === value && range.getClientRects().length > 0)
          return walker.currentNode
      }
      throw new Error(`no text “${value}”`)
    }
    const cutting = (node: Node) => {
      const boxes: DOMRect[] = []
      for (let box = node.parentElement; box && element.contains(box); box = box.parentElement)
        if (getComputedStyle(box).overflowY !== 'visible') boxes.push(box.getBoundingClientRect())
      return boxes
    }
    const beyond = (node: Node, { top, bottom }: DOMRect) =>
      Math.max(0, ...cutting(node).flatMap((clip) => [clip.top - top, bottom - clip.bottom]))
    const mark = textNode('Privat').parentElement!
    const words = textNode(wanted) // and `range` is around it
    // As high as the letters of the font reach, with the tails of g, p and y.
    const line = range.getClientRects()[0]!
    const box = mark.getBoundingClientRect()
    const clip = words.parentElement!.getBoundingClientRect()
    /** What is left of `rect` after everything around `node` that cuts off, each direction by itself. */
    const visible = (node: Node, rect: DOMRect) => {
      let { left, right, top, bottom } = rect
      for (let box = node.parentElement; box && element.contains(box); box = box.parentElement) {
        const [style, clip] = [getComputedStyle(box), box.getBoundingClientRect()]
        if (style.overflowX !== 'visible') [left, right] = [Math.max(left, clip.left), Math.min(right, clip.right)]
        if (style.overflowY !== 'visible') [top, bottom] = [Math.max(top, clip.top), Math.min(bottom, clip.bottom)]
      }
      return { left, right, top, bottom }
    }
    const seen = visible(mark, box)
    const isOnMark = (node: Node, rect: DOMRect) => {
      const other = visible(node, rect)
      return (
        Math.min(seen.right, other.right) - Math.max(seen.left, other.left) > 0.5 &&
        Math.min(seen.bottom, other.bottom) - Math.max(seen.top, other.top) > 0.5
      )
    }
    const covered: string[] = []
    for (const control of element.querySelectorAll('button, [role="progressbar"]'))
      if (isOnMark(control, control.getBoundingClientRect()))
        covered.push(control.getAttribute('aria-label') ?? control.outerHTML)
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const node = texts.currentNode
      range.selectNodeContents(node)
      if (!mark.contains(node) && [...range.getClientRects()].some((rect) => isOnMark(node, rect)))
        covered.push(node.nodeValue!)
    }
    return {
      covered,
      isMarkInside: cutting(mark).length > 0,
      cutMark: beyond(mark, box),
      cutText: beyond(words, line),
      apart: Math.abs((box.top + box.bottom) / 2 - (line.top + line.bottom) / 2),
      gap: line.left - box.right,
      grown: clip.height - parseFloat(getComputedStyle(words.parentElement!).lineHeight),
    }
  }, text)

test('the mark "Privat" and the line it is in are not cut off, and cover nothing', async ({ openAs, newUser, isMobile }) => {
  const admin = await newUser('admin')
  const long = 'yang panjang supaya pinggirnya terpotong gapyjq '.repeat(4).trim()
  const book = await upload(admin.api, sample(`Buku ${unique('gapyjq')} ${long}`), undefined, true)
  const current = await upload(admin.api, sample())
  const authors = [`Penggagas ${long}`.slice(0, 190).trim()]
  await json(await admin.api.patch(`/api/books/${book.id}`, { data: { authors } }))
  for (const [{ id }, minutesAgo] of [[book, 2], [current, 1]] as const) {
    const client_updated_at = new Date(Date.now() - minutesAgo * 60_000).toISOString()
    const data = { page: 2, percentage: 30, client_updated_at }
    await json(await admin.api.put(`/api/books/${id}/progress`, { data }))
  }
  const page = await openAs(admin)

  const expectWhole = async (item: Locator, text: string, where: string) => {
    await expect(item.getByText('Privat', { exact: true })).toBeVisible()
    for (const width of isMobile ? [320, 360, 390] : [1280]) {
      await page.setViewportSize({ width, height: 800 })
      for (const size of ['100%', '150%', '200%']) {
        await page.evaluate((fontSize) => {
          document.documentElement.style.fontSize = fontSize
        }, size)
        const found = await besideMark(item, text)
        const at = `${where}, ${width} at ${size}: ${JSON.stringify(found)}`
        expect.soft(found.covered, at).toEqual([])
        expect.soft(found.isMarkInside, at).toBe(false)
        expect.soft(found.cutMark, at).toBeLessThanOrEqual(0.5)
        expect.soft(found.cutText, at).toBeLessThanOrEqual(0.5)
        expect.soft(found.apart, at).toBeLessThanOrEqual(1)
        expect.soft(found.gap, at).toBeGreaterThan(0)
        expect.soft(found.grown, at).toBeLessThanOrEqual(0.5)
      }
    }
  }

  // Not the large book: the one below it.
  await page.goto('/')
  const small = page
    .getByRole('region', { name: 'Lanjutkan membaca' })
    .getByRole('link', { name: `Privat ${book.title}` })
  await expectWhole(small, book.title, 'Beranda')

  await searchFor(page, book)
  await page.getByRole('button', { name: /^Tampilan dan/ }).click()
  await page.getByRole('radio', { name: 'Daftar' }).click()
  await page.keyboard.press('Escape')
  await expectWhole(catalog(page).getByRole('listitem'), authors[0], 'Katalog')

  await page.goto(`/admin/books?q=${book.title.split(' ')[1]}`)
  await expectWhole(page.getByRole('row', { name: book.title }), authors[0], 'Kelola buku')
})
