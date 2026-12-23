// Annotations that others made public (AB-034) against the Go server and a real browser.
//   ADMIN=mail:password USER_B=mail:password node public-layer.mjs http://localhost:8080 <bookId>
// ADMIN is an admin, USER_B is not. The book needs text on page 1 to 3 and no annotations of these
// users yet. The address must be APP_BASE_URL of the server.
import { check, pageReady, run, sleep } from './lib.mjs'

const [base, book = '1'] = process.argv.slice(2)
const [admin, reader] = [process.env.ADMIN, process.env.USER_B].map((user = '') => {
  const colon = user.indexOf(':')
  return { email: user.slice(0, colon), password: user.slice(colon + 1) }
})

const tabsFit = () => {
  const list = document.querySelector('[role=tablist]')
  const { left, right } = list.getBoundingClientRect()
  return [...list.children].every((tab) => {
    const box = tab.getBoundingClientRect()
    return box.left >= left && box.right <= right && tab.scrollWidth <= tab.clientWidth + 1
  })
}

await run(async (browser) => {
  const device = async (user, viewport, options = {}) => {
    const context = await browser.newContext({ viewport, ...options })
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
  const read = async (page) => {
    await page.goto(`${base}/read/${book}`)
    await pageReady(page, 1)
    await sleep(500)
  }
  const book_id = Number(book)
  const marked = { book_id, page: 1, quote: 'teks bersama', rects: [[0.2, 0.3, 0.5, 0.03]] }

  // ---- The other user shares -----------------------------------------------------------------
  const b = await device(reader, { width: 1280, height: 800 })
  const open = await send(b, 'POST', '/api/highlights', { ...marked, color: 'green', is_public: true })
  const body = '**penting** <img src=x onerror=alert(1)> [x](https://contoh.id)'
  await send(b, 'POST', '/api/notes', { book_id, highlight_id: open.data.id, body })
  await send(b, 'POST', '/api/highlights', { ...marked, quote: 'rahasia' })
  await send(b, 'POST', '/api/notes', { book_id, page: 1, body: 'soal halaman', is_public: true })

  // ---- The admin, on a phone ------------------------------------------------------------------
  const phone = { deviceScaleFactor: 2, hasTouch: true, isMobile: true }
  const a = await device(admin, { width: 360, height: 740 }, phone)
  const requests = []
  a.on('request', (request) => requests.push(request.url()))
  await send(a, 'POST', '/api/highlights', { ...marked, color: 'yellow' })
  await read(a)
  const shared = a.locator('[data-annotation^=public]') // also behind the sheet
  const isOff = () => !requests.some((url) => url.endsWith('/annotations/public'))
  check('off at first, and not loaded', (await shared.count()) === 0 && isOff())
  await a.getByRole('button', { name: 'Anotasi' }).click()
  await a.getByRole('tab', { name: 'Publik' }).click()
  check('three tabs fit on 360 px', await a.evaluate(tabsFit))
  await a.getByRole('switch').click()
  await shared.waitFor()
  check('what is private stays out', (await a.getByText('rahasia').count()) === 0)
  await a.reload()
  await pageReady(a, 1)
  await shared.waitFor()
  check('still on after a reload', true)

  const box = await shared.locator('[data-underline]').first().boundingBox()
  await a.touchscreen.tap(box.x + 20, box.y + box.height / 2)
  await sleep(400)
  const own = a.getByRole('group', { name: 'Highlight', exact: true })
  check('a tap opens the own highlight first', await own.isVisible())
  await a.getByRole('button', { name: 'Anotasi berikutnya di sini' }).click()
  const card = a.getByRole('group', { name: /^Highlight dari/ })
  await card.waitFor()
  check(
    'then that of the other, formatted without HTML',
    (await card.locator('strong').count()) === 1 && (await card.locator('img').count()) === 0,
  )

  // ---- Moderation -------------------------------------------------------------------------------
  await card.getByRole('button', { name: 'Hapus' }).click()
  const dialog = a.getByRole('alertdialog')
  check('the question says for whom it is gone', /juga dari akun/.test(await dialog.textContent()))
  await dialog.getByRole('button', { name: 'Hapus' }).click()
  await a.getByText('Highlight publik dihapus.').waitFor()
  await sleep(500)
  const focused = await a.evaluate(() => document.activeElement.tagName)
  check('the focus is not lost', focused !== 'BODY', focused)
  const place = () => a.locator('.agam-scroller').evaluate((pages) => pages.scrollTop)
  const before = await place()
  await a.keyboard.press('ArrowRight')
  await sleep(600)
  check('and the arrow keys still turn the page', (await place()) > before)
  const left = (await send(b, 'GET', `/api/books/${book}/annotations`)).data
  check(
    'only that one is gone for its owner',
    left.highlights.length === 1 && left.highlights[0].quote === 'rahasia',
  )

  // ---- A reader can only read --------------------------------------------------------------------
  const mine = (await send(a, 'GET', `/api/books/${book}/annotations`)).data.highlights[0].id
  await send(a, 'PATCH', `/api/highlights/${mine}`, { is_public: true })
  await read(b)
  check('the choice of one user is not that of another', (await b.getByRole('button', { name: /^Highlight dari/ }).count()) === 0)
  await b.getByRole('button', { name: 'Anotasi' }).click()
  await b.getByRole('tab', { name: 'Publik' }).click()
  check('and in the panel of wide screens', await b.evaluate(tabsFit))
  await b.getByRole('switch').click()
  const theirs = b.getByRole('button', { name: /^Highlight dari/ })
  await theirs.waitFor()
  await b.getByRole('tabpanel').getByRole('listitem').first().getByRole('button').click()
  await sleep(400)
  const buttons = await b
    .getByRole('group', { name: /^Highlight dari/ })
    .getByRole('button')
    .allTextContents()
  check('a reader has nothing to change or delete', !buttons.some((text) => /Hapus|Catatan|Privat/.test(text)), buttons)
  const refused = await send(b, 'DELETE', `/api/highlights/${mine}`)
  check('nor does the server allow it', refused.status === 403, String(refused.status))

  // ---- Withdrawn ----------------------------------------------------------------------------------
  await send(a, 'PATCH', `/api/highlights/${mine}`, { is_public: false })
  await b.getByRole('switch').click()
  await b.getByRole('switch').click()
  await b.getByText('Belum ada anggota lain', { exact: false }).waitFor()
  check('what is withdrawn is gone when switched on again', (await theirs.count()) === 0)
})
