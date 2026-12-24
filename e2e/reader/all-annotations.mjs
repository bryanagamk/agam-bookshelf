// The overview of annotated books, the annotations of one book, export and import (AB-035) against the Go server and a browser.
//   USER_A=mail:password USER_B=mail:password node all-annotations.mjs http://localhost:8080 <bookId>
// The book needs text on 10 pages; both users have no annotations yet. The address must be
// APP_BASE_URL of the server.
import { readFile, writeFile } from 'node:fs/promises'
import { check, pageReady, run, sleep } from './lib.mjs'

const [base, book = '1'] = process.argv.slice(2)
const [userA, userB] = [process.env.USER_A, process.env.USER_B].map((user = '') => {
  const colon = user.indexOf(':')
  return { email: user.slice(0, colon), password: user.slice(colon + 1) }
})
const fits = () => document.documentElement.scrollWidth <= window.innerWidth

await run(async (browser) => {
  const device = async (user, options) => {
    const context = await browser.newContext(options)
    const page = await context.newPage()
    page.on('pageerror', (error) => check('no page error', false, error.message))
    await page.goto(`${base}/login`)
    await page.getByLabel('Email').fill(user.email)
    await page.getByLabel('Kata sandi', { exact: true }).fill(user.password)
    await page.keyboard.press('Enter')
    await page.waitForURL((url) => !url.pathname.startsWith('/login'))
    return page
  }
  const send = (page, method, path, body) =>
    page.evaluate(
      async ([method, path, body]) => {
        const headers = { 'Content-Type': 'application/json' }
        const response = await fetch(path, { method, headers, body: body && JSON.stringify(body) })
        return { status: response.status, data: await response.json().catch(() => null) }
      },
      [method, path, body],
    )
  const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true }
  const book_id = Number(book)

  // ---- An account with something in it --------------------------------------------------------
  const a = await device(userA, phone)
  const add = (path, body) => send(a, 'POST', `/api/${path}`, { book_id, ...body })
  for (let i = 0; i < 70; i++) {
    const place = { page: 1 + (i % 9), rects: [[0.15, 0.1 + i / 100, 0.5, 0.02]] }
    const color = ['yellow', 'green', 'blue', 'red'][i % 4]
    await add('highlights', { ...place, color, quote: `kutipan nomor ${i} tentang angin` })
  }
  const last = await add('highlights', {
    ...{ page: 10, color: 'red', rects: [[0.15, 0.2, 0.5, 0.02]] },
    ...{ quote: 'pelaut membaca bintang', is_public: true },
  })
  // The server refuses dangerous links itself; the page is checked in its unit tests.
  const body = '**rasi** [klik](https://contoh.id)'
  const noted = await send(a, 'POST', '/api/notes', { book_id, highlight_id: last.data.id, body })
  check('the account is prepared', noted.status === 201, noted)
  await add('notes', { page: 4, body: 'soal halaman empat' })
  await add('bookmarks', { page: 2, label: 'mulai' })

  // ---- The page --------------------------------------------------------------------------------
  await a.goto(`${base}/annotations`)
  const row = a.getByRole('list', { name: 'Buku dengan anotasi' }).getByRole('link')
  await row.waitFor()
  check('the overview counts them', /1 bookmark.*71 highlight.*2 catatan/s.test(await row.textContent()), await row.textContent())
  check('the overview fits on 360 px', await a.evaluate(fits))
  await row.tap()
  await a.getByRole('tab', { name: 'Bookmark 1' }).waitFor()
  check('the page of a book fits on 360 px', await a.evaluate(fits))
  await a.getByRole('tab', { name: 'Catatan 2' }).tap()
  await a.waitForURL(/\/annotations\/\d+\?tab=note/)
  await a.getByText('soal halaman empat').waitFor()
  check('its notes: of a page and of a highlight', (await a.locator('[data-opens]').count()) === 2)

  // ---- Everything across books: a filter that leaves out one page note --------------------------
  await a.goto(`${base}/annotations?type=highlight`)
  const links = a.locator('[data-opens]')
  await links.first().waitFor()
  check('nothing is wider than 360 px', await a.evaluate(fits))
  const before = await links.count()
  await links.last().scrollIntoViewIfNeeded()
  await a.waitForFunction((n) => document.querySelectorAll('[data-opens]').length > n, before)
  check('more is loaded while scrolling', (await links.count()) === 71, String(await links.count()))
  const hrefs = await a.locator('main a').evaluateAll((all) => all.map((link) => link.href))
  check('the link in a note works', hrefs.includes('https://contoh.id/'))

  await a.getByRole('searchbox').fill('bintang')
  await a.getByText('pelaut membaca bintang').waitFor()
  await a.waitForURL(/q=bintang/)
  await a.waitForFunction(() => document.querySelectorAll('[data-opens]').length === 1)
  check('the search finds the one', true)
  await a.getByRole('link', { name: 'pelaut membaca bintang' }).tap()
  await a.waitForURL(/\/read\//)
  await pageReady(a, 10)
  const card = a.getByRole('group', { name: 'Highlight', exact: true })
  await card.waitFor()
  check('its card opens on its page', /rasi/.test(await card.textContent()))
  await a.keyboard.press('Escape')
  await card.waitFor({ state: 'detached' })
  await a.touchscreen.tap(180, 480) // shows the controls
  await sleep(500)
  await a.getByRole('link', { name: 'Kembali ke detail buku' }).tap()
  await a.waitForURL(/\/annotations\?.*q=bintang/)
  await links.first().waitFor()
  check('and back to the same search', (await links.count()) === 1)

  // ---- Looking something up is not reading on -------------------------------------------------
  const progress = async () => (await send(a, 'GET', `/api/books/${book}/progress`)).data
  const pages = (await send(a, 'GET', `/api/books/${book}`)).data.page_count
  // Low on the page, where more of the next one is in view, and on the last page.
  const place = (y) => ({ color: 'blue', rects: [[0.15, y, 0.5, 0.02]] })
  await add('highlights', { ...place(0.9), page: 6, quote: 'rendah sekali' })
  await add('highlights', { ...place(0.2), page: pages, quote: 'penutup buku' })
  const readTo3 = () =>
    send(a, 'PUT', `/api/books/${book}/progress`, {
      ...{ page: 3, percentage: 12, client_updated_at: new Date().toISOString() },
    })
  const look = async (word, page) => {
    await readTo3()
    await sleep(1100) // the server compares whole seconds
    await a.goto(`${base}/annotations?q=${word}`)
    await links.first().tap()
    await pageReady(a, page)
    await card.waitFor()
  }
  const leave = async () => {
    await a.goBack()
    await a.waitForURL(/\/annotations\?q=/)
    await sleep(700)
    return progress()
  }
  await look('rendah', 6)
  await a.locator('.agam-scroller').evaluate((pages) => pages.scrollBy(0, 30))
  await a.setViewportSize({ width: 740, height: 360 })
  await sleep(300)
  await a.setViewportSize(phone.viewport)
  await sleep(300)
  check('the address keeps the place until then', /page=6/.test(a.url()), a.url())
  let now3 = await leave()
  check('looking, a small scroll and turning the device keep the position', now3.page === 3, now3)
  await look('penutup', pages)
  await a.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  now3 = await leave()
  check('the last page does not finish the book', now3.page === 3 && now3.status === 'reading', now3)
  await look('rendah', 6)
  await a.keyboard.press('Escape')
  await a.locator('.agam-scroller').focus()
  await a.keyboard.press('ArrowRight')
  await sleep(800)
  check('then the link is forgotten', new URL(a.url()).search === '', a.url())
  now3 = await leave()
  check('reading on from there is kept', now3.page === 7, now3)

  await a.goto(`${base}/annotations?q=${encodeURIComponent('?!')}`)
  await a.getByText(/Tanda baca tidak bisa dicari/).waitFor()
  check('punctuation finds nothing', (await links.count()) === 0)
  await a.goto(`${base}/annotations?type=note`)
  await links.first().waitFor()
  check('notes: of a page and of a highlight', (await links.count()) === 2)
  await a.getByRole('button', { name: 'Filter, 1 aktif' }).tap()
  await a.getByRole('dialog').getByRole('button', { name: /./ }).first().waitFor()
  await sleep(500)
  check('the filters fit on 360 px', await a.evaluate(fits))
  await a.keyboard.press('Escape')

  // ---- Export ------------------------------------------------------------------------------------
  await a.goto(`${base}/annotations/${book}`)
  await a.getByRole('button', { name: 'Export' }).tap()
  const saving = a.waitForEvent('download')
  await a.getByRole('button', { name: 'Unduh .md' }).tap()
  const download = await saving
  check('the file has a name of its own', /\.md$/.test(download.suggestedFilename()), download.suggestedFilename())
  const text = await readFile(await download.path(), 'utf8')
  check('it has everything', /pelaut membaca/.test(text) && /soal halaman/.test(text) && /mulai/.test(text))

  // ---- Import into another account -------------------------------------------------------------
  const broken = `${await download.path()}-broken.md`
  await writeFile(broken, text.replace(/"page":10/, '"page":9999'))
  const b = await device(userB, { viewport: { width: 1280, height: 800 } })
  await b.goto(`${base}/books/${book}`)
  await b.getByRole('button', { name: 'Import' }).click()
  const input = b.getByLabel('Berkas anotasi')
  await input.setInputFiles(broken)
  const dialog = b.getByRole('dialog')
  await dialog.getByText('Tidak bisa diimpor', { exact: true }).waitFor()
  check('the preview says what is wrong and where', /baris \d+/.test(await dialog.textContent()), (await dialog.textContent()).slice(0, 300))
  const stored = async () => (await send(b, 'GET', `/api/books/${book}/annotations`)).data
  check('the preview has stored nothing', (await stored()).highlights.length === 0)
  await input.setInputFiles(await download.path())
  await dialog.getByRole('button', { name: 'Import 75 anotasi' }).click()
  await dialog.getByText('Import selesai').waitFor()
  const now = await stored()
  check(
    'everything is there, and private',
    now.highlights.length === 73 &&
      now.page_notes.length === 1 &&
      now.bookmarks.length === 1 &&
      now.highlights.every(({ is_public }) => !is_public),
  )
  await dialog.getByRole('button', { name: 'Selesai' }).click()
  await b.getByRole('link', { name: '73 highlight, 2 catatan, 1 bookmark' }).waitFor()
  check('the page of the book counts them', true)
  await b.getByRole('button', { name: 'Import' }).click()
  await b.getByLabel('Berkas anotasi').setInputFiles(await download.path())
  await dialog.getByText('sudah ada, dilewati').waitFor()
  check('a second time adds nothing', (await dialog.getByRole('button', { name: /^Import/ }).count()) === 0)
  await b.getByLabel('Berkas anotasi').setInputFiles({
    ...{ name: 'lain.md', mimeType: 'text/markdown', buffer: Buffer.from('# bukan export') },
  })
  await dialog.getByRole('alert').waitFor()
  check('another file is refused with a reason', true, await dialog.getByRole('alert').textContent())
})
