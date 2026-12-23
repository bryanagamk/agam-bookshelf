// Reading progress (AB-031) against the Go server and a real browser.
//   USER_A=mail:password USER_B=mail:password node progress.mjs http://localhost:8080 <bookId>
// The address must be APP_BASE_URL of the server, or it refuses the beacons. The book needs at
// least 200 pages, a file of more than 256 KB, and no progress of these users yet.
import { check, run, sleep } from './lib.mjs'

const [base, book = '1'] = process.argv.slice(2)
const [userA, userB] = [process.env.USER_A, process.env.USER_B].map((user = '') => {
  const colon = user.indexOf(':')
  return { email: user.slice(0, colon), password: user.slice(colon + 1) }
})
const PROGRESS = `/api/books/${book}/progress`

async function signIn(page, { email, password }) {
  await page.goto(`${base}/login`)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Kata sandi', { exact: true }).fill(password)
  await page.keyboard.press('Enter')
  await page.waitForURL((url) => !url.pathname.startsWith('/login'))
}
async function read(page) {
  await page.goto(`${base}/read/${book}`)
  await page.waitForSelector('[data-page-number][aria-busy="false"]')
}
const pageInput = (page) => page.locator('input[aria-label*="alaman"]').first()
const shownPage = async (page) => Number(await pageInput(page).inputValue())
async function goTo(page, number) {
  await pageInput(page).fill(String(number))
  await pageInput(page).press('Enter')
  await sleep(200)
}
const stored = (page) => page.evaluate((path) => fetch(path).then((r) => r.json()), PROGRESS)

await run(async (browser) => {
  const writes = []
  const device = async (user) => {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } })
    context.on('request', (request) => {
      if (request.url().endsWith(PROGRESS) && request.method() !== 'GET') {
        writes.push({ at: Date.now(), body: request.postDataJSON() })
      }
    })
    await signIn(await context.newPage(), user)
    return context
  }
  const open = async (context) => {
    const page = await context.newPage()
    await read(page)
    return page
  }

  const contextA = await device(userA)
  let a = await open(contextA)
  check('a new book opens at page 1', (await shownPage(a)) === 1)
  await sleep(1000)
  await goTo(a, 42)
  await a.close({ runBeforeUnload: true })
  await sleep(700)

  const b = await open(await device(userA))
  check('device B continues where a closed tab of device A was', (await shownPage(b)) === 42)

  await sleep(5200)
  writes.length = 0
  await b.locator('.agam-scroller').focus()
  for (let i = 0; i < 45; i++) {
    await b.keyboard.press('ArrowRight')
    await sleep(350)
  }
  await sleep(5500)
  const gaps = writes.slice(1).map(({ at }, i) => at - writes[i].at)
  // The browser reports a request some milliseconds after the timer that sent it.
  check('at most one request in 5 s', writes.length > 2 && gaps.every((gap) => gap > 4900), gaps)
  check('the last page is stored', (await stored(b)).page === (await shownPage(b)))

  a = await open(contextA)
  await sleep(1100)
  await goTo(a, 150)
  await sleep(5300)
  await b.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await sleep(1000)
  check('a tab that is shown again follows the other device', (await shownPage(b)) === 150)
  check('with a way back', await b.getByText(/Kembali ke hlm/).isVisible())

  await contextA.setOffline(true)
  await goTo(a, 152)
  await sleep(6000)
  await contextA.setOffline(false)
  await sleep(5500)
  check('pages read offline are sent later', (await stored(a)).page === 152)
  await contextA.setOffline(true)
  await goTo(a, 160)
  await a.close({ runBeforeUnload: true })
  await sleep(500) // `close` does not wait
  await contextA.setOffline(false)
  a = await open(contextA)
  check('also when the tab was closed offline', (await shownPage(a)) === 160)

  const refuse = (route) => route.fulfill({ status: 403 })
  const file = `**/api/books/${book}/file`
  await a.route(file, refuse)
  await goTo(a, 199)
  const warning = a.getByText('Sebagian halaman gagal dimuat')
  await sleep(2500)
  const warned = await warning.isVisible()
  await a.unroute(file, refuse)
  await a.evaluate(() => window.dispatchEvent(new Event('online')))
  await sleep(2000)
  check('missing parts of the file arrive once online', warned && !(await warning.isVisible()))

  // Another device reads on before the document is open here.
  await a.close()
  await sleep(1100)
  await contextA.route(file, (route) => route.fulfill({ status: 503 }))
  a = await contextA.newPage()
  await a.goto(`${base}/read/${book}`)
  await a.getByRole('button', { name: 'Coba lagi' }).waitFor()
  await goTo(b, 120)
  await sleep(5500)
  await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await sleep(1000)
  await contextA.unroute(file)
  await a.getByRole('button', { name: 'Coba lagi' }).click()
  await a.waitForSelector('[data-page-number][aria-busy="false"]')
  await sleep(1500)
  const reopened = [await shownPage(a), (await stored(a)).page]
  check('a file that opens late does not undo that', reopened.join() === '120,120', reopened)

  // Another tab signs in as somebody else while a position is still waiting.
  await sleep(5000)
  await goTo(a, 170)
  await sleep(300)
  await goTo(a, 180)
  writes.length = 0
  const other = await contextA.newPage()
  await other.goto(`${base}/healthz`)
  await other.evaluate(async ({ email, password }) => {
    await fetch('/api/auth/logout', { method: 'POST' })
    const headers = { 'Content-Type': 'application/json' }
    const body = JSON.stringify({ email, password })
    await fetch('/api/auth/login', { method: 'POST', headers, body })
    const me = await fetch('/api/auth/me').then((response) => response.json())
    localStorage.setItem('agam.session', String(me.id))
  }, userB)
  await sleep(6000)
  check('never sent for another account', !writes.some(({ body }) => body.page === 180), writes)
  check('who starts at their own page', (await stored(other)).page === 1)
})
