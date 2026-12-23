// Bookmarks, highlights and notes (AB-033) against the Go server and a real browser.
//   USER_A=mail:password USER_B=mail:password node annotations.mjs http://localhost:8080 <bookId>
// The book needs at least 10 pages with text, and no annotations of these users yet. The address
// must be APP_BASE_URL of the server.
import { check, pageReady, run, sleep } from './lib.mjs'

const [base, book = '1'] = process.argv.slice(2)
const [userA, userB] = [process.env.USER_A, process.env.USER_B].map((user = '') => {
  const colon = user.indexOf(':')
  return { email: user.slice(0, colon), password: user.slice(colon + 1) }
})
const PHONE = {
  viewport: { width: 360, height: 740 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
}

/** Selects words of the text layer, as the browser does it. */
const select = (page, number, first, last) =>
  page.evaluate(
    ([number, first, last]) => {
      const layer = document.querySelector(`[data-page-number="${number}"] .agam-text-layer`)
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
      const words = []
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        for (const match of node.data.matchAll(/\S+/g))
          words.push([node, match.index, match.index + match[0].length])
      getSelection().setBaseAndExtent(words[first][0], words[first][1], words[last][0], words[last][2])
    },
    [number, first, last],
  )

await run(async (browser) => {
  const device = async (user, options = { viewport: { width: 1280, height: 800 } }) => {
    const context = await browser.newContext(options)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base })
    const page = await context.newPage()
    page.on('pageerror', (error) => check('no page error', false, error.message))
    await page.goto(`${base}/login`)
    await page.getByLabel('Email').fill(user.email)
    await page.getByLabel('Kata sandi', { exact: true }).fill(user.password)
    await page.keyboard.press('Enter')
    await page.waitForURL((url) => !url.pathname.startsWith('/login'))
    return page
  }
  const read = async (page, number) => {
    await page.goto(`${base}/read/${book}`)
    await pageReady(page, number)
  }
  const stored = (page) =>
    page.evaluate((id) => fetch(`/api/books/${id}/annotations`).then((r) => r.json()), book)
  const button = (page, name, exact = true) => page.getByRole('button', { name, exact })
  const marks = (page) => page.locator('[data-annotation]')
  /** Opens a highlight like a finger or mouse does: on its first line. */
  const tapMark = async (page, index) => {
    const box = await marks(page).nth(index).locator('[data-outline]').first().boundingBox()
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    if (page.viewportSize().width < 700) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    await page.getByRole('group', { name: 'Highlight' }).waitFor()
    await sleep(300)
  }
  const mark = async (page, number, first, last) => {
    await select(page, number, first, last)
    await button(page, /^Tandai/, false).click()
  }
  const focused = (page) =>
    page.evaluate(() => {
      const { activeElement } = document
      return activeElement.dataset.annotation ? 'mark' : activeElement.className || activeElement.tagName
    })

  // ---- Everything, on a phone -------------------------------------------------------------------
  const phone = await device(userA, PHONE)
  await read(phone, 1)
  await phone.locator('.agam-scroller').focus()
  for (let i = 0; i < 7; i++) {
    await phone.keyboard.press('ArrowRight')
    await sleep(150)
  }
  await pageReady(phone, 8)
  await select(phone, 8, 30, 44)
  await button(phone, /^Tandai/, false).waitFor()
  const spoken = await phone.locator('p[role=status].sr-only').first().textContent()
  check('the button is announced', spoken.includes('Tandai'), spoken)
  await button(phone, /^Tandai/, false).click()
  check('a highlight shows at once', (await marks(phone).count()) === 1)
  check('the selection is gone', await phone.evaluate(() => getSelection().isCollapsed))
  await sleep(500)

  await select(phone, 8, 60, 70)
  await button(phone, 'Catatan').click()
  const note = phone.getByLabel('Isi catatan')
  await note.fill('**Tebal** <img src=x onerror=alert(1)> [situs](https://contoh.id) - x')
  await button(phone, 'Simpan').click()
  await sleep(700)
  await tapMark(phone, 1)
  const card = phone.getByRole('group', { name: 'Highlight' })
  check(
    'the note is formatted, without HTML',
    (await card.locator('strong').count()) === 1 &&
      (await card.locator('img').count()) === 0 &&
      (await card.locator('a').getAttribute('href')) === 'https://contoh.id/',
  )
  await button(phone, 'Hijau').click()
  await card.getByRole('button', { name: /^Privat/ }).click()
  const warning = await phone.getByRole('alertdialog').textContent()
  check('what public means is said before', /nama Anda/.test(warning), warning)
  await button(phone, 'Jadikan publik').click()
  await sleep(500)
  await phone.keyboard.press('Escape')
  await phone.touchscreen.tap(180, 640) // the controls
  await sleep(600)
  const dock = await phone.evaluate(() => {
    const bar = document.querySelector('.agam-dock')
    return [...bar.querySelectorAll('button')].every((item) => {
      const [a, b] = [item.getBoundingClientRect(), bar.getBoundingClientRect()]
      return a.left >= b.left - 8 && a.right <= b.right + 1 && item.scrollWidth <= item.clientWidth + 1
    })
  })
  check('the controls fit on 360 px', dock)
  await button(phone, 'Bookmark halaman ini').click()
  await button(phone, 'Beri label').click()
  await phone.getByLabel('Label').fill('Tiga penantian')
  await button(phone, 'Simpan').click()
  await sleep(500)

  // ---- All of it is there after a reload and on another device ----------------------------------
  const desk = await device(userA)
  await desk.goto(`${base}/read/${book}`)
  await pageReady(desk, 8)
  await sleep(500)
  check('both highlights are on another device', (await marks(desk).count()) === 2)
  await button(desk, 'Anotasi').click()
  const panel = desk.getByRole('region', { name: 'Anotasi' })
  check('the panel shows note and visibility', /Tebal[^]*Publik/.test(await panel.textContent()))
  await desk.getByRole('tab', { name: 'Bookmark' }).click()
  check('and the bookmark with its label', (await panel.getByText('Tiga penantian').count()) === 1)
  await button(desk, 'Hapus bookmark halaman 8').click()
  await button(desk, 'Urungkan').click()
  await sleep(600)
  let data = await stored(desk)
  check('undo restores a bookmark', data.bookmarks[0]?.label === 'Tiga penantian', data.bookmarks)

  await desk.getByRole('tab', { name: 'Highlight & Catatan' }).click()
  await button(desk, /Tulis catatan halaman 8/, false).click()
  await desk.getByLabel('Isi catatan').fill('Soal halaman ini')
  await button(desk, 'Simpan').click()
  await sleep(500)
  await button(desk, 'Catatan halaman').click()
  check(
    'a page note opens from its mark',
    await desk.getByRole('group', { name: 'Catatan halaman 8' }).isVisible(),
  )
  await desk.keyboard.press('Escape')
  await button(desk, 'Tutup anotasi').click()

  // ---- Keyboard ---------------------------------------------------------------------------------
  await select(desk, 8, 100, 104)
  await button(desk, /^Tandai/, false).focus()
  await desk.keyboard.press('Enter')
  await sleep(400)
  check('the focus goes on to the new highlight', (await focused(desk)) === 'mark', await focused(desk))
  await desk.keyboard.press('Enter')
  await sleep(300)
  await desk.keyboard.press('Escape')
  await sleep(200)
  check('and back to it from its menu', (await focused(desk)) === 'mark', await focused(desk))
  await desk.keyboard.press('Enter')
  await button(desk, 'Hapus').focus()
  await desk.keyboard.press('Enter')
  await sleep(500)
  check('never to nothing after deleting', (await focused(desk)) !== 'BODY', await focused(desk))
  await button(desk, 'Urungkan').click()
  await sleep(700)
  check('undo restores a highlight', (await stored(desk)).highlights.length === 3)

  // ---- Two devices ------------------------------------------------------------------------------
  const index = 2 // the one just restored, without a note
  await tapMark(desk, index)
  await card.waitFor({ state: 'detached' }).catch(() => {})
  await button(desk, 'Catatan').click()
  await desk.getByLabel('Isi catatan').fill('dari laptop')
  data = await stored(desk)
  const target = data.highlights.find((highlight) => !highlight.note && highlight.quote.length < 60)
  await phone.evaluate(
    ([book_id, highlight_id]) =>
      fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ book_id, highlight_id, body: 'dari ponsel' }),
      }),
    [Number(book), target.id],
  )
  await button(desk, 'Simpan').click()
  await button(desk, 'Gabungkan keduanya').click()
  await button(desk, 'Simpan').click()
  await sleep(500)
  data = await stored(desk)
  const merged = data.highlights.find(({ id }) => id === target.id).note.body
  check('notes of two devices can be merged', merged === 'dari ponsel\n\ndari laptop', merged)

  await tapMark(desk, index)
  await button(desk, 'Catatan').click()
  await desk.getByLabel('Isi catatan').fill('tetap ada')
  await phone.evaluate((id) => fetch(`/api/highlights/${id}`, { method: 'DELETE' }), target.id)
  await button(desk, 'Simpan').click()
  await button(desk, 'Simpan sebagai catatan halaman').click()
  await sleep(500)
  data = await stored(desk)
  check(
    'the text survives a highlight deleted elsewhere',
    data.page_notes.some(({ body }) => body === 'tetap ada') && data.highlights.length === 2,
  )

  // ---- Without a connection ---------------------------------------------------------------------
  await desk.context().setOffline(true)
  await mark(desk, 8, 120, 126)
  await desk.getByText('Highlight belum tersimpan', { exact: false }).waitFor()
  await tapMark(desk, 2)
  await button(desk, 'Catatan').click()
  await desk.getByLabel('Isi catatan').fill('ditulis di kereta')
  await button(desk, 'Simpan').click()
  await desk.getByRole('alert').getByText('Tidak dapat terhubung').waitFor()
  check(
    'an error leaves the text in place',
    (await desk.getByLabel('Isi catatan').inputValue()) === 'ditulis di kereta',
  )
  await desk.close({ runBeforeUnload: true })
  await sleep(300)
  const again = await desk.context().newPage()
  await desk.context().setOffline(false)
  await again.goto(`${base}/read/${book}`)
  await pageReady(again, 8)
  await sleep(1000)
  data = await stored(again)
  check('the highlight is sent on the next visit, once', data.highlights.length === 3)
  await button(again, 'Anotasi').click()
  await button(again, /ditulis di kereta/, false).click()
  await button(again, 'Simpan').click()
  await sleep(500)
  data = await stored(again)
  check(
    'and its note is still there to save',
    data.highlights.some(({ note }) => note?.body === 'ditulis di kereta'),
  )

  // ---- One of two pages fails -------------------------------------------------------------------
  let posts = 0
  await again.route('**/api/highlights', (route) =>
    route.request().method() === 'POST' && ++posts === 2 ? route.abort() : route.fallback(),
  )
  await button(again, 'Halaman berikutnya').click()
  await pageReady(again, 9)
  await again.evaluate(() => {
    const words = (number) => {
      const layer = document.querySelector(`[data-page-number="${number}"] .agam-text-layer`)
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
      const nodes = []
      for (let node = walker.nextNode(); node; node = walker.nextNode())
        if (node.data.trim().length > 10) nodes.push(node)
      return nodes
    }
    getSelection().setBaseAndExtent(words(8).at(-1), 0, words(9)[1], 8)
  })
  await button(again, /^Tandai/, false).click()
  await again.getByText('belum tersimpan', { exact: false }).first().waitFor()
  data = await stored(again)
  check('one part of a selection over two pages is saved', data.highlights.length === 4)
  await button(again, 'Coba lagi').first().click()
  await sleep(700)
  data = await stored(again)
  check('trying again adds only the other', data.highlights.length === 5, data.highlights.length)
  await again.unrouteAll()

  // ---- The keyboard of a phone --------------------------------------------------------------------
  await tapMark(phone, 0)
  await button(phone, 'Catatan').click()
  await sleep(500)
  const above = await phone.evaluate(async () => {
    // What both systems report while a keyboard of 300 px lies over the page.
    const viewport = window.visualViewport
    Object.defineProperty(viewport, 'height', { configurable: true, value: innerHeight - 300 })
    viewport.dispatchEvent(new Event('resize'))
    await new Promise((resolve) => setTimeout(resolve, 400))
    const field = document.querySelector('textarea').getBoundingClientRect()
    const save = [...document.querySelectorAll('button[type=submit]')].at(-1).getBoundingClientRect()
    return { top: field.top, save: save.bottom, visible: innerHeight - 300 }
  })
  check('field and button stay above the keyboard', above.top > 0 && above.save <= above.visible, above)
  await phone.keyboard.press('Escape')
  await sleep(500)
  const moved = await phone.evaluate(
    () => document.querySelector('.agam-reader').getBoundingClientRect().top,
  )
  check('nothing but the pages has scrolled', moved === 0, moved)

  // ---- Signed out while writing -----------------------------------------------------------------
  await tapMark(phone, 0)
  await button(phone, 'Catatan').click()
  await phone.getByLabel('Isi catatan').fill('sebelum sesi habis')
  await phone.context().clearCookies()
  await button(phone, 'Simpan').click()
  await phone.waitForURL(/login/)
  await phone.getByLabel('Email').fill(userA.email)
  await phone.getByLabel('Kata sandi', { exact: true }).fill(userA.password)
  await phone.keyboard.press('Enter')
  await phone.waitForURL(/read/)
  await phone.waitForSelector('[data-page-number][aria-busy="false"]')
  await sleep(500)
  await phone.touchscreen.tap(180, 640)
  await sleep(500)
  if (!(await button(phone, 'Anotasi').isVisible())) await phone.touchscreen.tap(180, 640)
  await button(phone, 'Anotasi').click()
  check(
    'after logging in again the text is there',
    await button(phone, /sebelum sesi habis/, false).isVisible(),
  )

  // ---- Another account ----------------------------------------------------------------------------
  const other = await device(userB)
  await read(other, 1)
  data = await stored(other)
  check('another user sees none of it', data.highlights.length + data.bookmarks.length === 0)

  // ---- A thousand -----------------------------------------------------------------------------------
  await other.evaluate(async (book_id) => {
    const post = (path, body) =>
      fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    for (let i = 0; i < 1000; i += 20) {
      await Promise.all(
        Array.from({ length: 20 }, (_, j) => {
          const n = i + j
          const quote = `Kutipan ${n} `.repeat(12).trim()
          const rects = [[0.1, 0.05 + (n % 40) * 0.02, 0.8, 0.015]]
          return post('/api/highlights', { book_id, page: (n % 10) + 1, quote, rects })
        }),
      )
    }
  }, Number(book))
  const loads = []
  other.on('requestfinished', (request) => {
    if (request.url().endsWith('/annotations')) loads.push(request.timing().responseEnd)
  })
  await read(other, 1)
  await sleep(800)
  const opened = await other.evaluate(async () => {
    const start = performance.now()
    document.querySelector('button[aria-label="Anotasi"]').click()
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
    return Math.round(performance.now() - start)
  })
  check('1,000 highlights load', loads[0] < 300, `${Math.round(loads[0])} ms`)
  check('the panel with 1,000 opens quickly', opened < 400, `${opened} ms`)
  const turned = await other.evaluate(async () => {
    const start = performance.now()
    document.querySelector('button[aria-label="Halaman berikutnya"]').click()
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
    return Math.round(performance.now() - start)
  })
  check('and pages still turn at once', turned < 200, `${turned} ms`)
})
