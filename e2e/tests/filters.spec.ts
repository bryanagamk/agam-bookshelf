import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { type Book, json, sample, unique } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

/** Three books that the search for `word` finds, and nothing else. */
async function library(newBook: (book: ReturnType<typeof sample>) => Promise<Book>, librarian: APIRequestContext) {
  const word = unique('saring')
  const tags = [unique('sastra, '), unique('sejarah')] as const
  const authors = [`${unique('Ayu')}, S.S.`, unique('Bima')] as const
  const publishers = [`${unique('Cahaya')} "Baru" & Co, Inc.`, unique('Duta')] as const
  const add = async (name: string, data: object) => {
    const book = await newBook(sample(`${word} ${name}`))
    await json(await librarian.patch(`/api/books/${book.id}`, { data }))
    return book
  }
  const books = {
    satu: await add('satu', { language: 'sw', tags: [tags[0]], authors: [authors[0]], publisher: publishers[0] }),
    dua: await add('dua', { language: 'is', tags: [tags[1]], authors: [authors[0]], publisher: publishers[1] }),
    tiga: await add('tiga', { language: 'sw', tags: [...tags], authors: [authors[1]], publisher: publishers[0] }),
  }
  return { word, tags, authors, publishers, books }
}

/** The results are exactly these books. */
async function expectBooks(page: Page, word: string, ...names: string[]) {
  const items = page.getByRole('list', { name: 'Buku' }).getByRole('listitem')
  for (const name of names) await expect(items.filter({ hasText: `${word} ${name}` })).toBeVisible()
  await expect(items).toHaveCount(names.length)
}

const chips = (page: Page) =>
  page.getByRole('list', { name: 'Filter aktif' }).getByRole('button', { name: /^Hapus filter/ })

/** Finds a value among those of all tests, and ticks or unticks it. */
async function toggle(group: Locator, value: string) {
  const all = group.getByRole('button', { name: /^Lihat semua/ })
  const box = group.getByRole('checkbox', { name: value })
  await expect(group.getByRole('checkbox').first()).toBeVisible()
  if ((await all.isVisible()) && !(await box.isVisible())) await all.click()
  const search = group.getByRole('searchbox')
  if (await search.isVisible()) await search.fill(value)
  const wasOn = await box.isChecked()
  await box.click()
  await expect(box).toBeChecked({ checked: !wasOn })
}

const optionsButton = (page: Page) => page.getByRole('button', { name: /^Tampilan dan filter/ })

/** In the sheet or popover of the options. */
async function toggleInOptions(page: Page, filter: string, value: string) {
  await optionsButton(page).click()
  const options = page.getByRole('dialog', { name: 'Tampilan dan filter' })
  await options.getByRole('tab', { name: filter }).click()
  await toggle(options.getByRole('tabpanel', { name: filter }), value)
  await page.keyboard.press('Escape')
  await expect(options).toBeHidden()
}

test('readers find books by language, tag, author and publisher', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  isMobile,
}) => {
  const { word, tags, authors, publishers } = await library(newBook, librarian)
  const page = await openAs(await newUser())
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 }) // room for the panel
  const pick = (filter: string, value: string) =>
    isMobile
      ? toggleInOptions(page, filter, value)
      : toggle(page.getByRole('region', { name: filter, exact: true }), value)

  await page.goto(`/?q=${word}`)
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
  await pick('Bahasa', 'Swahili')
  await expectBooks(page, word, 'satu', 'tiga')
  await pick('Bahasa', 'Islandia')
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
  await pick('Tag', tags[1])
  await expectBooks(page, word, 'dua', 'tiga')
  await pick('Penulis', authors[0])
  await expectBooks(page, word, 'dua')
  await pick('Penulis', authors[1])
  await expectBooks(page, word, 'dua', 'tiga')
  await pick('Penerbit', publishers[0])
  await expectBooks(page, word, 'tiga')
  await expect(chips(page)).toHaveCount(6)

  await page.reload()
  await expectBooks(page, word, 'tiga')
  await expect(chips(page)).toHaveCount(6)
  await chips(page).filter({ hasText: tags[1] }).click()
  await expectBooks(page, word, 'satu', 'tiga')
  await pick('Bahasa', 'Swahili')
  await expect(page.getByRole('heading', { name: 'Tidak ada buku yang cocok' })).toBeVisible()
  await pick('Penerbit', publishers[1]) // still usable, although nothing matches
  await expectBooks(page, word, 'dua')

  await page.getByRole('button', { name: 'Hapus semua filter' }).click()
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
  await expect(chips(page)).toHaveCount(0)
  await page.goBack()
  await expectBooks(page, word, 'dua')
})

test('readers find books by rating', async ({ openAs, newUser, newBook, librarian, isMobile }) => {
  const { word, books } = await library(newBook, librarian)
  const [reader, other] = [await newUser(), await newUser()]
  const rate = async (user: typeof reader, book: Book, rating: number) =>
    json(await user.api.put(`/api/books/${book.id}/reviews/mine`, { data: { rating } }))
  await rate(reader, books.satu, 5)
  await rate(other, books.satu, 4)
  await rate(other, books.dua, 3)
  const page = await openAs(reader)
  if (!isMobile) await page.setViewportSize({ width: 1440, height: 900 })
  const pick = async (rating: number) => {
    const name = `${rating} bintang ke atas`
    if (!isMobile) return page.getByRole('region', { name: 'Rating' }).getByRole('button', { name }).click()
    await optionsButton(page).click()
    await page.getByRole('dialog', { name: 'Tampilan dan filter' }).getByRole('button', { name }).click()
    await page.keyboard.press('Escape')
  }
  await page.goto(`/?q=${word}`)
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
  await pick(3)
  await expectBooks(page, word, 'satu', 'dua') // the third has no reviews
  await pick(4)
  await expectBooks(page, word, 'satu')
  await expect(chips(page)).toHaveText(/Rating: 4 ke atas/)

  // A new review counts at once.
  await page.getByRole('link', { name: books.satu.title }).click()
  await page.getByRole('button', { name: 'Ubah ulasan' }).click()
  await page.getByRole('radio', { name: /^1 bintang/ }).check({ force: true })
  await page.getByRole('button', { name: 'Simpan perubahan' }).click()
  await expect(page.getByText('Ulasan disimpan').first()).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Tidak ada buku yang cocok' })).toBeVisible()
  await chips(page).click()
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
})

test('links with a filter work, also those of a book', async ({ openAs, newUser, newBook, librarian }) => {
  const { word, tags, authors, publishers, books } = await library(newBook, librarian)
  const series = unique('Seri')
  await json(await librarian.patch(`/api/books/${books.dua.id}`, { data: { series } }))
  const page = await openAs(await newUser())
  for (const [name, value, ...found] of [
    ['tag', tags[0], 'satu', 'tiga'],
    ['author', authors[0], 'satu', 'dua'],
    ['series', series, 'dua'],
  ] as const) {
    await page.goto(`/?${new URLSearchParams({ [name]: value })}`)
    await expectBooks(page, word, ...found)
    await expect(chips(page)).toContainText([value])
  }

  await page.goto(`/books/${books.satu.id}`)
  await page.getByRole('link', { name: publishers[0] }).click()
  await expectBooks(page, word, 'satu', 'tiga')
  await page.goto(`/books/${books.dua.id}`)
  await page.getByRole('link', { name: 'Islandia' }).click()
  await expect(chips(page)).toHaveText(/Bahasa: Islandia/)
  await expect(page).toHaveURL('/?language=is')
  await expect(page.getByRole('list', { name: 'Buku' })).toContainText(`${word} dua`)
})

test('a series is in the order of its numbers', async ({ openAs, newUser, newBook, librarian }) => {
  const series = unique('Seri')
  const books: Record<string, Book> = {}
  // Uploaded in an order that is neither that of the numbers nor that of the titles.
  for (const [name, series_index] of [
    ['delapan', 8],
    ['akhir b', null],
    ['satu', 1],
    ['sepuluh', 10],
    ['akhir a', null],
    ['dua', 2],
    ['sisipan', 1.5],
  ] as const) {
    books[name] = await newBook(sample(`${name} ${series}`))
    await json(await librarian.patch(`/api/books/${books[name].id}`, { data: { series, series_index } }))
  }
  const reader = await newUser()
  const page = await openAs(reader)
  const inOrder = (...names: string[]) =>
    expect(page.getByRole('list', { name: 'Buku' }).getByRole('listitem')).toContainText(
      names.map((name) => `${name} ${series}`),
    )
  const byNumber = ['satu', 'sisipan', 'dua', 'delapan', 'sepuluh', 'akhir a', 'akhir b']
  const byTitle = [...byNumber].sort()
  const options = page.getByRole('dialog', { name: 'Tampilan dan filter' })
  /** The sheet of a phone hides the list, so it is closed again. */
  const change = async (from: string, to: string) => {
    await optionsButton(page).click()
    await expect(options.getByRole('radio', { name: from })).toBeChecked()
    await options.getByRole('radio', { name: to }).click()
    await page.keyboard.press('Escape')
    await expect(options).toBeHidden()
  }

  await page.goto(`/books/${books.dua!.id}`)
  await page.getByRole('link', { name: series, exact: true }).click()
  await expect(page).toHaveURL(`/?series=${series}`)
  await inOrder(...byNumber)

  // Another order is possible, and stays.
  await change('Nomor seri', 'Judul A–Z')
  await inOrder(...byTitle)
  await page.reload()
  await inOrder(...byTitle)
  await change('Judul A–Z', 'Nomor seri')
  await inOrder(...byNumber)
  await expect(page).toHaveURL(`/?series=${series}`)

  // The order of the whole catalog, or of a shelf, does not come along into a series.
  const open = async () => {
    await optionsButton(page).click()
    await options.getByRole('radio', { name: 'Judul A–Z' }).click()
    const tab = options.getByRole('tab', { name: 'Seri' })
    if (await tab.isVisible()) await tab.click()
    const value = options.getByRole('button', { name: series })
    const search = options.getByRole('searchbox', { name: 'Cari seri' })
    await expect(options.getByRole('list', { name: 'Seri' }).getByRole('button').first()).toBeVisible()
    if (await search.isVisible()) await search.fill(series)
    await value.click()
    await page.keyboard.press('Escape')
    await expect(options).toBeHidden()
  }
  await page.goto('/')
  await open()
  await inOrder(...byNumber)
  await expect(page).toHaveURL(`/?series=${series}`)
  const { id } = await json<{ id: number }>(await reader.api.post('/api/shelves', { data: { name: 'Seri' } }))
  for (const name of ['sepuluh', 'akhir a', 'satu', 'dua'])
    expect((await reader.api.post(`/api/shelves/${id}/books/${books[name]!.id}`)).ok()).toBe(true)
  await page.goto(`/shelves/${id}`)
  await open()
  await inOrder('satu', 'dua', 'sepuluh', 'akhir a')
  await expect(page).toHaveURL(`/shelves/${id}?series=${series}`)
})

test('the books of a shelf are filtered the same way', async ({ openAs, newUser, newBook, librarian }) => {
  const { word, tags, books } = await library(newBook, librarian)
  const reader = await newUser()
  const { id } = await json<{ id: number }>(await reader.api.post('/api/shelves', { data: { name: 'Pilihan' } }))
  for (const book of [books.satu, books.dua])
    expect((await reader.api.post(`/api/shelves/${id}/books/${book.id}`)).ok()).toBe(true)
  const page = await openAs(reader)
  await page.goto(`/shelves/${id}`)
  await expectBooks(page, word, 'satu', 'dua')
  await toggleInOptions(page, 'Tag', tags[0])
  await expectBooks(page, word, 'satu')
  await toggleInOptions(page, 'Tag', tags[1])
  await expectBooks(page, word, 'satu', 'dua')
  await toggleInOptions(page, 'Bahasa', 'Islandia')
  await expectBooks(page, word, 'dua')
})

test('the panel is there only if it fits, and is not needed for the catalog', async ({
  openAs,
  newUser,
  newBook,
  librarian,
  isMobile,
  problems,
}) => {
  test.skip(isMobile, 'a phone has no panel')
  const { word, books } = await library(newBook, librarian)
  const page = await openAs(await newUser())
  const panel = page.getByRole('complementary', { name: 'Filter' })
  await page.setViewportSize({ width: 1279, height: 800 })
  await page.goto(`/?q=${word}`)
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
  await expect(panel).toBeHidden()

  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(panel.getByRole('heading').first()).toHaveText('Rating')
  await page.getByRole('button', { name: 'Lompat ke filter' }).press('Enter')
  await page.keyboard.press('Tab')
  await expect(panel.getByRole('button', { name: '4 bintang ke atas' })).toBeFocused()
  await panel.getByRole('checkbox').first().press('Space')
  await expect(chips(page)).toHaveCount(1)
  await optionsButton(page).click()
  await expect(page.getByRole('dialog').getByRole('tab')).toHaveCount(0)

  await page.route(/\/api\/(tags|authors)\?/, (route) => route.fulfill({ status: 400, json: {} }))
  await page.goto(`/?q=${word}`)
  await expectBooks(page, word, 'satu', 'dua', 'tiga')
  await expect(panel.getByRole('button', { name: 'Coba lagi' })).toHaveCount(2)
  await page.getByRole('link', { name: books.satu.title }).click()
  await expect(page.getByRole('heading', { name: books.satu.title })).toBeVisible()
  // The refused requests are in the console, once each.
  expect(problems.splice(0).every((problem) => problem.includes('400'))).toBe(true)
})
