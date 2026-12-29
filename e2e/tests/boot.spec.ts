// What is on the screen from the first moment until the first page is there (AB-071).
import { readFileSync } from 'node:fs'
import type { Page, Route } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { ratioOf } from '../support/images.ts'
import { json, sample, upload } from '../support/library.ts'
import { stored } from '../support/pwa.ts'
import { expect, test } from '../support/test.ts'

const COVER = readFileSync(new URL('../fixtures/blue.jpg', import.meta.url))

const APP = /\/assets\/index-[^/]+\.js$/
const STYLES = /\/assets\/index-[^/]+\.css$/
const HOME = /\/assets\/HomePage-[^/]+\.js$/
const ME = '**/api/auth/me'

const boot = (page: Page) => page.locator('#boot')
const bar = (page: Page) => page.getByRole('progressbar', { name: 'Memuat aplikasi' })
const slow = (page: Page) => boot(page).getByText('Masih memuat.')
const failed = (page: Page) => boot(page).getByText('Aplikasi gagal dimuat')
const reload = (page: Page) => boot(page).getByRole('link', { name: 'Muat ulang' })
const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })

/** Holds the answers to `url` until it is called. */
async function hold(page: Page, url: string | RegExp): Promise<() => Promise<void>> {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  const handler = async (route: Route) => {
    await released
    await route.continue()
  }
  await page.route(url, handler)
  return async () => release()
}

/** Writes down every frame that shows neither the opening screen nor a page. */
async function watchFrames(page: Page): Promise<() => Promise<{ frames: number; gaps: string[] }>> {
  await page.addInitScript(() => {
    const seen = { frames: 0, gaps: [] as string[] }
    Object.assign(window, { seen })
    const look = () => {
      requestAnimationFrame(look)
      // Before that nothing can be drawn at all.
      if (!document.getElementById('root')) return
      seen.frames++
      if (document.getElementById('boot')) return
      const title = document.querySelector('#root h1')
      if (!title || !document.styleSheets.length) seen.gaps.push(document.body.innerText.slice(0, 80))
    }
    requestAnimationFrame(look)
  })
  return () => page.evaluate(() => (window as unknown as { seen: { frames: number; gaps: string[] } }).seen)
}

test('is there before the app, moves with what is done, and gives way to the page', async ({ openAs, newUser }) => {
  const page = await openAs(await newUser())
  const seen = await watchFrames(page)
  const [styles, app, home, me] = [
    await hold(page, STYLES),
    await hold(page, APP),
    await hold(page, HOME),
    await hold(page, ME),
  ]
  await page.goto('/', { waitUntil: 'commit' })
  await expect(boot(page).locator('svg')).toBeVisible()
  await expect(bar(page)).toHaveJSProperty('value', 1)
  await styles()
  await expect(bar(page)).toHaveJSProperty('value', 2)
  await app()
  await expect(bar(page)).toHaveJSProperty('value', 3)
  await home()
  await expect(bar(page)).toHaveJSProperty('value', 4)
  // After the time it takes to say so, not at once.
  await expect(slow(page)).toBeVisible()
  await expect(reload(page)).toBeHidden()
  await me()
  await expect(boot(page)).toHaveCount(0)
  await expect(heading(page, 'Beranda')).toBeVisible()
  expect((await seen()).gaps).toEqual([])
})

test('does not move when the styles of the app arrive', async ({ openAs, newUser }) => {
  const page = await openAs(await newUser())
  const [styles] = [await hold(page, STYLES), await hold(page, APP)]
  await page.goto('/', { waitUntil: 'commit' })
  await expect(bar(page)).toBeVisible()
  // All that it can show at once, without waiting for it.
  const boxes = () =>
    boot(page).evaluate((screen) => {
      screen.getAnimations({ subtree: true }).forEach((animation) => animation.finish())
      return [...screen.querySelectorAll('svg, progress, p, a')].map((part) => {
        const { x, y, width, height } = part.getBoundingClientRect()
        return { x, y, width, height, font: getComputedStyle(part).font, color: getComputedStyle(part).color }
      })
    })
  const before = await boxes()
  await styles()
  await expect(bar(page)).toHaveJSProperty('value', 2)
  expect(await boxes()).toEqual(before)
  await expect(reload(page)).toBeVisible()
})

for (const [name, file] of [['program', APP], ['styles', STYLES]] as const)
  test(`says that the ${name} of the app could not be loaded, and loads it again`, async ({ page, problems }) => {
    let broken = true
    await page.route(file, (route) => (broken ? route.abort() : route.continue()))
    await page.goto('/invite#undangan')
    await expect(failed(page)).toBeVisible()
    await expect(boot(page).getByRole('status')).toContainText('Muat ulang. Bila tetap gagal')
    await expect(bar(page)).toBeHidden()
    await expect(slow(page)).toBeHidden()
    await expect(page.locator('#root')).toBeEmpty()
    await reload(page).click()
    await expect(failed(page)).toBeVisible()
    broken = false
    await reload(page).click()
    await expect(boot(page)).toHaveCount(0)
    await expect(page.locator('#root h1')).toBeVisible()
    expect(new URL(page.url()).pathname).toBe('/invite')
    problems.splice(0) // the files that this test took away
  })

for (const [width, height] of [[568, 256], [568, 320], [640, 360], [667, 375], [320, 480], [390, 844]] as const)
  test(`has its button on the screen at ${width} x ${height}`, async ({ page, problems }) => {
    await page.setViewportSize({ width, height })
    await page.route(APP, (route) => route.abort())
    const styles = await hold(page, STYLES)
    await page.goto('/', { waitUntil: 'commit' })
    const finish = () =>
      boot(page).evaluate((screen) =>
        screen.getAnimations({ subtree: true }).forEach((animation) => animation.finish()),
      )
    // First what is shown when it takes long, then when it failed.
    await expect(boot(page)).toBeAttached()
    await finish()
    await expect(slow(page)).toBeInViewport({ ratio: 1 })
    await expect(reload(page)).toBeInViewport({ ratio: 1 })
    await styles()
    await expect(failed(page)).toBeInViewport({ ratio: 1 })
    await expect(reload(page)).toBeInViewport({ ratio: 1 })
    const logo = (await boot(page).locator('svg').boundingBox())!
    expect(logo.y).toBeGreaterThanOrEqual(0)
    // Where the startup image of an iPhone has it (web/scripts/startup-images.ts).
    if (height >= 480) expect(logo).toEqual({ x: width / 2 - 36, y: height / 2 - 36, width: 72, height: 72 })
    // With larger text it does not fit, but can be reached.
    await boot(page).evaluate((screen) => (screen.style.zoom = '2'))
    await reload(page).focus()
    await expect(reload(page)).toBeInViewport({ ratio: 1 })
    problems.splice(0)
  })

for (const script of ['works', 'is missing'])
  test(`nothing behind it can be reached before the page is there: its script ${script}`, async ({
    openAs,
    newUser,
    problems,
  }) => {
    const page = await openAs(await newUser())
    if (script !== 'works') await page.route('**/boot.js*', (route) => route.abort())
    // What the browser tells a screen reader; Playwright itself does not look at `inert`.
    const session = await page.context().newCDPSession(page)
    const links = async () => {
      const { nodes } = await session.send('Accessibility.getFullAXTree')
      return nodes.filter(({ ignored, role }) => !ignored && role?.value === 'link').map(({ name }) => name?.value)
    }
    const me = await hold(page, ME)
    await page.goto('/', { waitUntil: 'commit' })
    await expect(bar(page)).toHaveJSProperty('value', 4)
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.closest('#root'))).toBeNull()
    }
    expect(await links()).toEqual([])
    await me()
    await expect(boot(page)).toHaveCount(0)
    await expect(page.locator('[inert]')).toHaveCount(0)
    expect(await links()).toContain('Katalog')
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Lewati ke konten utama' })).toBeFocused()
    if (script !== 'works') problems.splice(0)
  })

test('the login has its focus when it opens', async ({ page }) => {
  // Through the question who is signed in, and directly.
  for (const address of ['/shelves', '/login']) {
    await page.goto(address)
    await expect(page.getByLabel('Email')).toBeFocused()
    await expect(page.locator('[inert]')).toHaveCount(0)
  }
})

test('waits for the styles in a browser that does not make the program wait', async ({
  openAs,
  newUser,
  librarian,
}) => {
  // On the home page of this user, whatever other tests add to the library.
  const [book, user] = [await upload(librarian, sample(), COVER), await newUser()]
  const position = { page: 2, percentage: 33, client_updated_at: new Date(Date.now() - 60_000).toISOString() }
  await json(await user.api.put(`/api/books/${book.id}/progress`, { data: position }))
  const page = await openAs(user)
  const styles = await hold(page, STYLES)
  await page.goto('/', { waitUntil: 'commit' })
  await expect(page.locator('#boot ~ link[rel="stylesheet"]')).toBeAttached()
  // `import()` runs the same program without waiting for them. Not by changing the page with
  // `route.fulfill`: Chromium does not know where such a page is from, and keeps it from the covers.
  const html = await (await page.request.get('/')).text()
  const [, program] = /<script type="module"[^>]* src="([^"]+)"/.exec(html)!
  await page.evaluate((url) => import(url).then(() => {}), program)
  await page.waitForTimeout(500) // nothing tells that it will not start
  await expect(boot(page)).toBeVisible()
  await expect(page.locator('#root')).toBeEmpty()
  await styles()
  await expect(boot(page)).toHaveCount(0)
  await expect(heading(page, 'Beranda')).toBeVisible()
  await ratioOf(page.locator('#main').locator(`img[src^="/api/books/${book.id}/cover"]`).first())
})

test('leaves a page that could not be loaded to the app', async ({ openAs, newUser, problems }) => {
  const page = await openAs(await newUser())
  await page.route(HOME, (route) => route.abort())
  await page.goto('/')
  await expect(heading(page, 'Halaman gagal dimuat')).toBeVisible()
  await expect(boot(page)).toHaveCount(0)
  problems.splice(0)
})

test('works without its own script', async ({ openAs, newUser, problems }) => {
  const page = await openAs(await newUser())
  await page.route('**/boot.js*', (route) => route.abort())
  await page.goto('/')
  await expect(heading(page, 'Beranda')).toBeVisible()
  await expect(boot(page)).toHaveCount(0)
  problems.splice(0)
})

for (const [system, choice, background] of [
  ['light', 'dark', 'rgb(24, 29, 27)'],
  ['dark', 'light', 'rgb(253, 254, 253)'],
  ['dark', null, 'rgb(24, 29, 27)'],
] as const)
  test(`has the colours of the user: system ${system}, chosen ${choice}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: system })
    await page.addInitScript((theme) => theme && localStorage.setItem('agam.theme', theme), choice)
    const app = await hold(page, APP)
    await page.goto('/', { waitUntil: 'commit' })
    await expect(boot(page).locator('svg')).toBeVisible()
    await expect(boot(page)).toHaveCSS('background-color', background)
    await app()
    await expect(heading(page, 'Masuk')).toBeVisible()
    // The page goes on with the same colour.
    const same = await page.evaluate((colour) => {
      const context = document.createElement('canvas').getContext('2d')!
      const rgb = (value: string) => {
        context.fillStyle = value
        context.fillRect(0, 0, 1, 1)
        return [...context.getImageData(0, 0, 1, 1).data]
      }
      const [a, b] = [rgb(colour), rgb(getComputedStyle(document.body).backgroundColor)]
      return a.every((part, i) => Math.abs(part - b[i]) <= 1)
    }, background)
    expect(same).toBe(true)
  })

test('stays until the page is there, also at a book, at the login and without internet', async ({
  openAs,
  newUser,
  newBook,
  browser,
  problems,
}) => {
  const page = await openAs(await newUser())
  const book = await newBook()
  const open = async (target: Page, address: string, ready: () => Promise<void>) => {
    const seen = await watchFrames(target)
    await target.goto(address)
    await ready()
    await expect(boot(target)).toHaveCount(0)
    const { frames, gaps } = await seen()
    expect(frames, address).toBeGreaterThan(0)
    expect(gaps, address).toEqual([])
  }
  await open(page, `/read/${book.id}`, () => expect(page.getByRole('group', { name: 'Halaman 1', exact: true })).toBeVisible())
  await stored(page)

  const guest = await (await browser.newContext()).newPage()
  // Asks who is signed in first, and is sent on to the login.
  await open(guest, '/shelves', () => expect(heading(guest, 'Masuk')).toBeVisible())
  await guest.context().close()

  await page.context().setOffline(true)
  const offline = await page.context().newPage()
  await open(offline, '/', () => expect(offline.getByText('Belum ada buku offline')).toBeVisible())
  const reader = await page.context().newPage()
  await open(reader, `/read/${book.id}`, () => expect(reader.getByText('Butuh internet', { exact: true })).toBeVisible())
  ignoreOffline(problems)
})
