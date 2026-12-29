// The app without internet, and what a deploy does to pages that are open (AB-050).
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { stage } from '../harness/env.ts'
import { Deployment } from '../support/deployment.ts'
import { ignoreOffline } from '../support/guard.ts'
import { sample, upload } from '../support/library.ts'
import { PlainBrowser, type PlainPage } from '../support/plain-browser.ts'
import {
  type AnyPage,
  badge,
  inCharge,
  menu,
  REPLACED,
  stored,
  versionOf,
  workersAndCaches,
} from '../support/pwa.ts'
import { Reader } from '../support/reader.ts'
import { expect, test as base } from '../support/test.ts'

const test = base.extend<{ deployment: Deployment }>({
  deployment: async ({ playwright, problems }, use, testInfo) => {
    const deployment = await Deployment.start(playwright, testInfo.parallelIndex, testInfo.outputDir)
    await use(deployment)
    // What Chromium says about requests while the server is being replaced.
    const cutOff = /net::ERR_(CONNECTION_(REFUSED|RESET)|EMPTY_RESPONSE)/
    const others = problems.filter((problem) => !cutOff.test(problem))
    problems.splice(0, problems.length, ...others)
    await deployment.dispose()
  },
})

/** With a browser that has no debugger on its workers, in which a user is signed in. */
const plain = test.extend<{ device: PlainBrowser }>({
  device: async ({ browser, problems, deployment }, use, testInfo) => {
    const device = await PlainBrowser.start(browser, testInfo.outputDir, problems)
    await device.signIn((await deployment.newUser('Budi')).api)
    await use(device)
    await device.close()
  },
})

const titleOf = (page: AnyPage) =>
  page.evaluate(() => document.querySelector('h1')?.textContent).catch(String)

const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })
const needsInternet = (page: Page) => page.getByText('Butuh internet', { exact: true })
/** Within the app: no page is loaded, unless the app itself wants to. */
const go = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).filter({ visible: true }).click()

/** Every address that any cache of the app holds. */
const cached = (page: Page) =>
  page.evaluate(async () => {
    const urls: string[] = []
    for (const name of await caches.keys())
      for (const { url } of await (await caches.open(name)).keys()) urls.push(url)
    return urls
  })

test('opens without internet at any address, says so, and recovers by itself', async ({
  openAs,
  newUser,
  newBook,
  problems,
}) => {
  const user = await newUser()
  const book = await newBook()
  const first = await openAs(user)
  await first.goto('/')
  await stored(first)
  await first.close()

  const context = first.context()
  await context.setOffline(true)
  for (const address of ['/', '/catalog', '/shelves', '/annotations', `/books/${book.id}`, `/read/${book.id}`]) {
    const page = await context.newPage()
    await page.goto(address)
    // These have the books on this device instead.
    const message = ['/', '/catalog'].includes(address) ? page.getByText('Belum ada buku offline') : needsInternet(page)
    await expect(message, address).toBeVisible()
    await expect(page.getByRole('button', { name: 'Coba lagi' }), address).toHaveCount(0)
    if (!address.startsWith('/read')) await expect(badge(page), address).toBeVisible()
    await page.close()
  }
  const page = await context.newPage()
  await page.goto(`/books/${book.id}`)
  await expect(needsInternet(page)).toBeVisible()
  const reader = await context.newPage()
  await reader.goto(`/read/${book.id}`)
  await expect(needsInternet(reader)).toBeVisible()

  await context.setOffline(false)
  await expect(heading(page, book.title)).toBeVisible()
  await expect(badge(page)).toHaveCount(0)
  await expect(reader.getByRole('group', { name: 'Halaman 1', exact: true })).toBeVisible()
  ignoreOffline(problems)
})

test('opens when the server is down, and goes on when it is back', async ({ deployment, openAs }) => {
  const page = await openAs(await deployment.newUser('Budi'))
  await page.goto(deployment.app)
  await stored(page)
  await deployment.stop()
  await page.goto(`${deployment.app}/shelves`)
  await expect(badge(page)).toBeVisible()
  await deployment.deploy('current')
  // The browser never noticed anything, so the app asks by itself.
  await expect(badge(page)).toHaveCount(0)
  await expect(page.getByText('Rak gagal dimuat')).toHaveCount(0)
})

test('keeps the files of the app on the device, and nothing of the library', async ({
  openAs,
  newUser,
  newBook,
  read,
}) => {
  const page = await openAs(await newUser())
  const book = await newBook()
  await page.goto(`/books/${book.id}`)
  await stored(page)
  await page.reload()
  await expect(heading(page, book.title)).toBeVisible()
  await (await read(page, book)).painted(1)

  const urls = await cached(page)
  expect(urls.filter((url) => new URL(url).origin !== stage().app)).toEqual([])
  const paths = urls.map((url) => new URL(url).pathname)
  expect(paths.filter((path) => !/^\/($|assets\/|theme-init\.js$|boot\.js$|favicon\.svg$)/.test(path))).toEqual([])
  // All that reading needs, also what no book here has used.
  for (const file of [/\/pdf\.worker\b.*js$/, /\.wasm$/, /\.bcmap$/, /\.ttf$/, /\.pfb$/, /ReaderPage.*js$/])
    expect(paths.filter((path) => file.test(path)), String(file)).not.toEqual([])
})

// Right after a new worker took over, a navigation now and then never ends when Playwright is attached to
// the workers (about 1 of 100), in the same tab as in a new one. Without that it does not happen.
plain('a deploy reaches pages that are open, without a broken one', async ({ deployment, device, viewport }) => {
  /** To another page within the app, like `go`. Tells the version from before, or why it could not. */
  const move = async (page: PlainPage) => {
    try {
      await page.touch()
      return await page.evaluate(() => {
        const name = location.pathname === '/shelves' ? 'Katalog' : 'Rak'
        const links = [...document.querySelectorAll<HTMLElement>('nav a')]
        links.find((link) => link.textContent === name && link.offsetParent)!.click()
        return document.querySelector<HTMLMetaElement>('meta[name="agam-build"]')!.content
      })
    } catch (error) {
      return String(error) // it is being loaded
    }
  }
  /** A page that fails even for a moment is a problem, which the test finds at its end. */
  const watch = () => {
    new MutationObserver((_, observer) => {
      if (document.querySelector('h1')?.textContent !== 'Halaman gagal dimuat') return
      observer.disconnect()
      setTimeout(() => {
        throw new Error('Halaman gagal dimuat')
      })
    }).observe(document, { childList: true, subtree: true, characterData: true })
  }
  const page = await device.open(deployment.app, viewport, watch)
  await expect.poll(() => titleOf(page)).toBe('Beranda')
  const old = await stored(page)
  const other = await device.open(deployment.app, viewport, watch)
  await expect.poll(() => titleOf(other)).toBe('Beranda')
  // Who has touched the page is not interrupted: it changes at the next page, not by itself.
  await page.touch()
  await other.touch()

  await deployment.deploy('next')
  // Everything that this page had not loaded yet is gone from the server.
  expect(await move(page)).toBe(old)
  await expect.poll(() => titleOf(page)).toBe('Rak')

  // Opened from the device, so in the old version first (AB-073).
  const fresh = await device.open(`${deployment.app}/profile`, viewport, watch)
  await fresh.touch()
  await expect.poll(() => titleOf(fresh)).toBe('Profil')
  await expect.poll(() => move(fresh)).toMatch(new RegExp(`^(?!${old})\\w+$`))
  const next = await stored(fresh)
  expect(next).not.toBe(old)
  await inCharge(fresh)
  await fresh.goto(`${deployment.app}/profile`)
  await expect.poll(() => titleOf(fresh)).toBe('Profil versi berikutnya')

  // The other page is told when it is looked at again, and changes at the next page.
  await other.evaluate(() => void window.dispatchEvent(new Event('online')))
  expect(await versionOf(other)).toBe(old)
  await expect.poll(() => move(other)).toBe(next)

  // The page has no internet, and its worker no server.
  await fresh.setOffline()
  await deployment.stop()
  const before = await fresh.evaluate(() => performance.timeOrigin)
  await fresh.goto(`${deployment.app}/profile`)
  await expect.poll(() => fresh.evaluate(() => performance.timeOrigin).catch(() => 0)).toBeGreaterThan(before)
  await expect.poll(() => titleOf(fresh)).toBe('Profil versi berikutnya')
  const isOffline = () =>
    fresh.evaluate(() =>
      [...document.querySelectorAll('[role="status"]')].some((status) => status.textContent?.includes('Offline')),
    )
  await expect.poll(isOffline).toBe(true)
})

test('a page that has nothing on the device takes the new version when its own is gone', async ({
  browser,
  deployment,
}) => {
  const user = await deployment.newUser('Budi')
  const context = await browser.newContext({
    storageState: await user.api.storageState(),
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  await page.goto(deployment.app)
  await expect(heading(page, 'Beranda')).toBeVisible()
  await deployment.deploy('next')
  await page.evaluate(() => {
    history.pushState(null, '', '/profile')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(heading(page, 'Profil versi berikutnya')).toBeVisible()
  await context.close()
})

test('a deploy never reloads a book that is being read', async ({
  deployment,
  openAs,
  isMobile,
}) => {
  const user = await deployment.newUser('Budi')
  const book = await upload(deployment.root, sample())
  const page = await openAs(user)
  const loads: string[] = []
  await page.goto(deployment.app)
  await stored(page)
  await page.goto(`${deployment.app}/read/${book.id}`)
  const reader = new Reader(page, book, isMobile)
  await reader.painted(1)
  page.on('load', () => loads.push(page.url()))

  await deployment.deploy('next')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  // The new version is on the device and in charge, next to the one that this page still uses.
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).length)).toBe(2)
  await stored(page, await page.evaluate(async (own) => {
    const names = await caches.keys()
    return names.map((name) => name.replace('agam-app-', '')).find((name) => name !== own)
  }, await versionOf(page)))
  await reader.goTo(4)
  await expect
    .poll(async () => {
      const progress = await user.api.get(`/api/books/${book.id}/progress`)
      return ((await progress.json()) as { page: number }).page
    })
    .toBe(4)
  expect(loads).toEqual([])
})

/** This page knows of the next version, and would take it at the next change of the page. */
async function deployNext(deployment: Deployment, page: Page): Promise<string[]> {
  const loads: string[] = []
  page.on('load', () => loads.push(page.url()))
  await deployment.deploy('next')
  const checked = page.waitForResponse(`${deployment.app}/`)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await (await checked).finished()
  return loads
}

test('a deploy does not take a review that is not sent', async ({ deployment, openAs }) => {
  const book = await upload(deployment.root, sample())
  const page = await openAs(await deployment.newUser('Budi'))
  await page.goto(`${deployment.app}/books/${book.id}`)
  await stored(page)
  const comment = page.getByRole('textbox', { name: /^Komentar/ })
  await comment.fill('Belum selesai ditulis')
  const loads = await deployNext(deployment, page)
  await go(page, 'Rak')
  await expect(heading(page, 'Rak')).toBeVisible()
  await page.goBack()
  await expect(comment).toHaveValue('Belum selesai ditulis')
  expect(loads).toEqual([])

  // Without it nothing is in the way any more.
  await comment.fill('')
  await go(page, 'Rak')
  await expect.poll(() => loads).toHaveLength(1)
})

const LOCKED = new URL('../../testdata/pdf/encrypted-user-password.pdf', import.meta.url)
const uploads = (page: Page) => page.getByRole('list', { name: 'Daftar unggahan' }).getByRole('listitem')

test('a deploy does not take the list of failed uploads', async ({ deployment, openAs }) => {
  const page = await openAs(await deployment.newUser('Ani', 'admin'))
  await page.goto(`${deployment.app}/admin/upload`)
  await stored(page)
  await page.getByLabel('Pilih PDF').setInputFiles(fileURLToPath(LOCKED))
  await expect(uploads(page)).toContainText(/kata sandi/i)
  const loads = await deployNext(deployment, page)
  await go(page, 'Rak')
  await expect(heading(page, 'Rak')).toBeVisible()
  await page.goBack()
  await expect(uploads(page)).toContainText(/kata sandi/i)
  expect(loads).toEqual([])
})

test('a page that is gone after a deploy does not stop an upload', async ({ browser, deployment }) => {
  const user = await deployment.newUser('Ani', 'admin')
  const context = await browser.newContext({
    storageState: await user.api.storageState(),
    serviceWorkers: 'block', // so that the old page is nowhere any more
  })
  const page = await context.newPage()
  let sending = false
  await context.route(`${stage().storage}/**`, () => {
    sending = true // and never ends
  })
  await page.goto(`${deployment.app}/admin/upload`)
  const { title, pdf } = sample()
  await page
    .getByLabel('Pilih PDF')
    .setInputFiles({ name: `${title}.pdf`, mimeType: 'application/pdf', buffer: pdf })
  await expect.poll(() => sending).toBe(true)

  const loads = await deployNext(deployment, page)
  await go(page, 'Rak')
  await expect(heading(page, 'Halaman gagal dimuat')).toBeVisible()
  // What the error page itself waits for.
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.goBack()
  await expect(uploads(page)).toContainText(title)
  expect(loads).toEqual([])

  // Who wants it anyway is asked once, not again by the browser.
  const questions: string[] = []
  let answer = false
  page.on('dialog', (dialog) => {
    questions.push(dialog.type())
    void (answer ? dialog.accept() : dialog.dismiss())
  })
  await page.goForward()
  const reload = page.getByRole('button', { name: 'Muat ulang' })
  await reload.click()
  await page.getByRole('link', { name: 'Ke katalog' }).click()
  await expect.poll(() => questions).toEqual(['confirm', 'confirm'])
  expect(loads).toEqual([])
  answer = true
  await reload.click()
  await expect(heading(page, 'Rak')).toBeVisible()
  expect(questions).toEqual(['confirm', 'confirm', 'confirm'])
  expect(loads).toHaveLength(1)
  await context.close()
})

for (const storage of ['works', 'is blocked'])
  test(`a page that keeps failing is not loaded forever: browser says offline, storage ${storage}`, async ({
    browser,
    newUser,
    problems,
  }) => {
    const context = await browser.newContext({
      storageState: await (await newUser()).api.storageState(),
      serviceWorkers: 'block',
    })
    await context.addInitScript((blocked) => {
      Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false })
      if (blocked)
        Object.defineProperty(window, 'sessionStorage', {
          get: () => {
            throw new DOMException('blocked', 'SecurityError')
          },
        })
    }, storage !== 'works')
    await context.route(/\/assets\/ShelvesPage.*\.js$/, (route) => route.abort())
    const page = await context.newPage()
    const loads: string[] = []
    page.on('load', () => loads.push(page.url()))
    // Once by the test, and once more by the app where it can remember that.
    const expected = storage === 'works' ? 2 : 1
    await page.goto('/shelves')
    await expect(async () => {
      await expect(heading(page, 'Halaman gagal dimuat')).toBeVisible()
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      expect(loads.length).toBeGreaterThanOrEqual(expected)
    }).toPass()
    for (let i = 0; i < 3; i++) {
      await expect(heading(page, 'Halaman gagal dimuat')).toBeVisible()
      // The server has answered, so the app knows better than the browser.
      await expect(badge(page)).toHaveCount(0)
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
    }
    await expect(heading(page, 'Halaman gagal dimuat')).toBeVisible()
    expect(loads).toHaveLength(expected)
    // The button still does it.
    await page.getByRole('button', { name: 'Muat ulang' }).click()
    await expect.poll(() => loads.length).toBe(expected + 1)
    await context.close()
    problems.splice(0)
  })

test('a wrong word of the browser does not make the app blink when it is shown again', async ({
  openAs,
  newUser,
}) => {
  const page = await openAs(await newUser())
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }),
  )
  await page.goto('/')
  await expect(heading(page, 'Beranda')).toBeVisible()
  await expect(badge(page)).toHaveCount(0)
  const requests: string[] = []
  page.on('request', (request) => requests.push(new URL(request.url()).pathname))
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { seen })
    new MutationObserver(() => {
      if (document.body.innerText.includes('Offline')) seen.push('Offline')
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
    window.addEventListener('online', () => seen.push('online'))
    // Seen from the page: Playwright reports the end of a request only once its body was read, also
    // of a HEAD in some versions of Chromium, and the app only looks at the status.
    const { fetch } = window
    window.fetch = async (...args) => {
      const response = await fetch(...args)
      const { url, status } = response
      // After the app has reacted to it, and what it did is on the screen.
      if (url.endsWith('/healthz'))
        setTimeout(() => requestAnimationFrame(() => Object.assign(window, { answered: status })))
      return response
    }
  })
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')))
  await expect
    .poll(() => page.evaluate(() => (window as { answered?: number }).answered))
    .toBe(200)
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([])
  // Not the data once more.
  const asked = requests.filter((path) => ['/healthz', '/api/auth/me'].includes(path))
  expect(asked).toEqual(['/healthz'])
})

test('notices that the internet is back when the browser does not say so', async ({
  openAs,
  newUser,
  problems,
}) => {
  const page = await openAs(await newUser())
  await page.addInitScript(() =>
    window.addEventListener('online', (event) => event.isTrusted && event.stopImmediatePropagation(), true),
  )
  await page.goto('/')
  await stored(page)
  await page.context().setOffline(true)
  await page.goto('/shelves')
  await expect(needsInternet(page)).toBeVisible()
  await page.context().setOffline(false)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText('Belum ada rak')).toBeVisible()
  await expect(badge(page)).toHaveCount(0)
  ignoreOffline(problems)
})

test.describe('switched off from the server', () => {
  const OFF = { workers: 0, caches: ['milik-fitur-lain'] }

  plain('the service worker goes, and comes back', async ({ deployment, device, viewport }) => {
    const page = await device.open(deployment.app, viewport)
    await expect.poll(() => titleOf(page)).toBe('Beranda')
    await stored(page)
    await page.evaluate(() => caches.open('milik-fitur-lain').then(() => {}))

    await deployment.deploy('current', { SERVICE_WORKER: 'off' })
    await page.goto(`${deployment.app}/shelves`)
    await expect.poll(() => titleOf(page)).toBe('Rak')
    await expect.poll(() => workersAndCaches(page), REPLACED).toEqual(OFF)
    await page.evaluate(() => {
      const links = [...document.querySelectorAll<HTMLElement>('nav a')]
      links.find((link) => link.textContent === 'Katalog' && link.offsetParent)!.click()
    })
    await expect.poll(() => titleOf(page)).toBe('Katalog')

    await deployment.deploy('current')
    await page.goto(deployment.app)
    await expect.poll(() => titleOf(page)).toBe('Beranda')
    await stored(page)
  })

  plain('it goes with other tabs open, and stays away', async ({ deployment, device, viewport }) => {
    const old = await device.open(deployment.app, viewport)
    await expect.poll(() => titleOf(old)).toBe('Beranda')
    await stored(old)
    await old.evaluate(() => caches.open('milik-fitur-lain').then(() => {}))

    await deployment.deploy('current', { SERVICE_WORKER: 'off' })
    const page = await device.open(`${deployment.app}/shelves`, viewport)
    await expect.poll(() => titleOf(page)).toBe('Rak')
    await expect.poll(() => workersAndCaches(page), REPLACED).toEqual(OFF)

    // The tab from before looks for a new version, and another one is opened.
    const checked = () =>
      old.evaluate(() => performance.getEntriesByName(`${location.origin}/`, 'resource').length)
    const before = await checked()
    await old.evaluate(() => void window.dispatchEvent(new Event('online')))
    await expect.poll(checked).toBeGreaterThan(before)
    const next = await device.open(`${deployment.app}/profile`, viewport)
    await expect.poll(() => titleOf(next)).toBe('Profil')
    // It has loaded what registers the service worker, which calls off that it is removed.
    const loaded = () =>
      next.evaluate(() =>
        performance.getEntriesByType('resource').some(({ name }) => /\/updates-[^/]+\.js$/.test(name)),
      )
    await expect.poll(loaded).toBe(true)
    await expect.poll(() => workersAndCaches(next), REPLACED).toEqual(OFF)
    await old.close()
    await page.close()
    await expect.poll(() => workersAndCaches(next), REPLACED).toEqual(OFF)
  })
})

test('also takes over a page that was still loading when the app was stored', async ({ openAs, newUser }) => {
  const page = await openAs(await newUser())
  let answer!: () => void
  const mayAnswer = new Promise<void>((resolve) => (answer = resolve))
  await page.route('**/profile', async (route) => {
    await mayAnswer
    await route.continue()
  })
  const asked = page.waitForRequest('**/profile')
  const opening = page.goto('/profile')
  await asked
  const other = await page.context().newPage()
  await other.goto('/')
  await stored(other)
  answer()
  await opening
  await stored(page)
})

test('stores the app after all when a file of it could not be loaded, without opening it anew', async ({
  openAs,
  newUser,
}) => {
  const page = await openAs(await newUser())
  const context = page.context()
  let failures = 0
  await context.route('**/assets/*.bcmap', (route) => {
    failures++
    return route.fulfill({ status: 404 })
  })
  await page.goto('/')
  await expect.poll(() => failures).toBeGreaterThan(0)
  const isRegistered = () =>
    page.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration()))
  await expect.poll(isRegistered).toBe(false)
  await context.unroute('**/assets/*.bcmap')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await stored(page)
})

test('repairs what the browser threw away', async ({ openAs, newUser }) => {
  const page = await openAs(await newUser())
  await page.goto('/')
  await stored(page)
  const all = (await cached(page)).length
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name)
  })
  await page.reload()
  await expect(heading(page, 'Beranda')).toBeVisible()
  await expect.poll(async () => (await cached(page)).length).toBe(all)
})

test('without internet, logging out says that it did not happen', async ({
  openAs,
  newUser,
  isMobile,
  problems,
}) => {
  const user = await newUser()
  const page = await openAs(user)
  await page.goto('/')
  await stored(page)
  await page.context().setOffline(true)
  await page.goto('/')
  await expect(badge(page)).toBeVisible()
  await menu(page, user.name, isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Keluar butuh internet' })).toBeAttached()
  expect((await user.api.get('/api/auth/me')).status()).toBe(200)
  ignoreOffline(problems)
})

test('nothing of an account is left after logging out or switching, also in another tab', async ({
  openAs,
  newUser,
  isMobile,
  problems,
}) => {
  const [budi, siti] = [await newUser('reader', 'Budi Lama'), await newUser('reader', 'Siti Baru')]
  const page = await openAs(budi)
  await page.goto('/')
  await stored(page)
  const other = await page.context().newPage()
  await other.goto('/shelves')
  await expect(heading(other, 'Rak')).toBeVisible()
  await menu(page, budi.name, isMobile)
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await expect(heading(page, 'Masuk')).toBeVisible()
  await expect(heading(other, 'Masuk')).toBeVisible()

  const kept = () => page.evaluate(() => JSON.stringify(localStorage))
  expect(await kept()).not.toContain('Budi Lama')
  await page.context().setOffline(true)
  await other.goto('/shelves')
  await expect(needsInternet(other)).toBeVisible()
  await expect(other.getByText('Budi Lama')).toHaveCount(0)
  await page.context().setOffline(false)
  await expect(heading(other, 'Masuk')).toBeVisible()

  await other.getByLabel('Email').fill(siti.email)
  await other.getByLabel('Kata sandi', { exact: true }).fill(siti.password)
  await other.getByRole('button', { name: 'Masuk' }).click()
  await expect(heading(other, 'Rak')).toBeVisible()
  await expect.poll(kept).toContain('Siti Baru')
  await page.context().setOffline(true)
  await other.goto('/profile')
  await expect(other.getByLabel('Nama tampilan')).toHaveValue('Siti Baru')
  await expect(other.getByText('Budi Lama')).toHaveCount(0)
  ignoreOffline(problems)
})

test('a session that ended is not opened again without internet', async ({ openAs, newUser, problems }) => {
  const user = await newUser()
  const page = await openAs(user)
  await page.goto('/')
  await stored(page)
  await user.api.post('/api/auth/logout')
  await page.goto('/')
  await expect(heading(page, 'Masuk')).toBeVisible()
  await page.context().setOffline(true)
  await page.goto('/')
  await expect(needsInternet(page)).toBeVisible()
  await expect(page.getByText(user.name)).toHaveCount(0)
  ignoreOffline(problems)
})

test('can be installed', async ({ page }) => {
  await page.goto('/')
  const href = await page.locator('link[rel="manifest"]').getAttribute('href')
  const response = await page.request.get(href!)
  expect(response.headers()['content-type']).toBe('application/manifest+json')
  const manifest = (await response.json()) as { display: string; icons: { src: string; sizes: string }[] }
  expect(manifest.display).toBe('standalone')
  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  const icons = [...manifest.icons, { src: touchIcon!, sizes: '180x180' }]
  for (const { src, sizes } of icons) {
    const size = await page.evaluate(async (url) => {
      const image = new Image()
      image.src = url
      await image.decode()
      return `${image.naturalWidth}x${image.naturalHeight}`
    }, src)
    expect(size, src).toBe(sizes)
  }
})

test('in the installed app on an iPhone, a PDF opens outside of the app', async ({ openAs, newUser, newBook, librarian }) => {
  const book = await newBook()
  await librarian.patch(`/api/books/${book.id}`, { data: { download_allowed: true } })
  const page = await openAs(await newUser())
  await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }))
  await page.goto(`/books/${book.id}`)
  // Chromium downloads it; an iPhone shows another site in a sheet with "Selesai".
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Unduh PDF' }).click(),
  ])
  expect(new URL(download.url()).origin).toBe(stage().storage)
  expect(new URL(page.url()).pathname).toBe(`/books/${book.id}`)
})
