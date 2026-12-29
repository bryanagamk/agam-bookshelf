// What is on the screen from the first moment until the first page is there (AB-071).
import type { Page, Route } from '@playwright/test'
import { ignoreOffline } from '../support/guard.ts'
import { stored } from '../support/pwa.ts'
import { expect, test } from '../support/test.ts'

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
    await expect(boot(page).getByRole('status')).toContainText('Periksa koneksi internet, lalu muat ulang.')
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
