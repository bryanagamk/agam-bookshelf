// The app opens from the device at once, whatever the server does, and still gets what is new (AB-073).
import type { Page } from '@playwright/test'
import { stage } from '../harness/env.ts'
import { Deployment } from '../support/deployment.ts'
import { ignoreOffline } from '../support/guard.ts'
import { sample, upload } from '../support/library.ts'
import { PlainBrowser } from '../support/plain-browser.ts'
import { type AnyPage, badge, inCharge, REPLACED, stored, versionOf, workersAndCaches } from '../support/pwa.ts'
import { Reader } from '../support/reader.ts'
import { SlowServer } from '../support/slow-server.ts'
import { expect, test as base } from '../support/test.ts'

/** What Chromium says about requests while the server is away or being replaced. */
function dropCutOff(problems: string[]) {
  const cutOff = /net::ERR_(CONNECTION_(REFUSED|RESET)|EMPTY_RESPONSE)/
  problems.splice(0, problems.length, ...problems.filter((problem) => !cutOff.test(problem)))
}

const test = base.extend<{ deployment: Deployment; slow: SlowServer }>({
  deployment: async ({ playwright, problems }, use, testInfo) => {
    const deployment = await Deployment.start(playwright, testInfo.parallelIndex, testInfo.outputDir)
    await use(deployment)
    await deployment.dispose()
    dropCutOff(problems)
  },
  slow: async ({ problems }, use) => {
    const slow = await SlowServer.start(stage().app)
    await use(slow)
    await slow.stop()
    dropCutOff(problems)
  },
})

const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })
const go = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).filter({ visible: true }).click()

/** Counts the pages that are loaded from now on. */
function countLoads(page: Page): string[] {
  const loads: string[] = []
  page.on('domcontentloaded', () => loads.push(page.url()))
  return loads
}

for (const [server, delay] of [
  ['answers after 3 seconds', 3000],
  ['never answers', Infinity],
  ['cannot be reached', 0],
] as const)
  test(`the logo and the bar are there at once: the server ${server}`, async ({ openAs, newUser, slow }, testInfo) => {
    const first = await openAs(await newUser())
    await first.goto(slow.app)
    await stored(first)
    const context = first.context()
    await first.close()

    const page = await context.newPage()
    await page.addInitScript(() => {
      // As from the home screen. Chromium cannot pretend that, so the rules for it are made to hold for
      // all, before anything is drawn.
      new MutationObserver((_, observer) => {
        for (const rule of document.styleSheets[0]?.cssRules ?? []) {
          if (!(rule instanceof CSSMediaRule) || rule.conditionText !== '(display-mode: standalone)') continue
          rule.media.mediaText = 'all'
          observer.disconnect()
        }
      }).observe(document, { childList: true, subtree: true })
      const look = () => {
        const parts = document.querySelectorAll('#boot svg, #boot progress')
        const shown = [...parts].filter((part) => getComputedStyle(part).visibility === 'visible')
        // The frame after this one has them on the screen.
        if (shown.length === 2) requestAnimationFrame(() => Object.assign(window, { shownAt: performance.now() }))
        else requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })
    if (delay) slow.delay = delay
    else await slow.stop()
    await page.goto(slow.app, { waitUntil: 'commit' })
    const shownAt = () => page.evaluate(() => (window as { shownAt?: number }).shownAt ?? 0)
    await expect.poll(shownAt).toBeGreaterThan(0)
    const shown = await shownAt()
    testInfo.annotations.push({ type: 'opening screen', description: `${Math.round(shown)} ms` })
    // Far less than any of these servers takes, also on a busy machine.
    expect(shown).toBeLessThan(2000)
    if (Number.isFinite(delay)) await expect(heading(page, 'Beranda')).toBeVisible()
    await context.close() // before the server is gone, which it would complain about
  })

// In a browser without Playwright, which counts as a user who touches the page whenever it looks at it.
test('after a deploy, an app that is opened becomes the new version by itself', async ({
  browser,
  deployment,
  problems,
  viewport,
}, testInfo) => {
  const device = await PlainBrowser.start(browser, testInfo.outputDir, problems)
  try {
    await device.signIn((await deployment.newUser('Budi')).api)
    const state = (page: AnyPage) =>
      page
        .evaluate(() => ({
          title: document.querySelector('h1')?.textContent,
          loadedAt: performance.timeOrigin,
          reloads: Object.keys(JSON.parse(sessionStorage.getItem('agam.reloads') ?? '{}') as object).length,
        }))
        .catch(() => undefined)
    const titleOf = async (page: AnyPage) => (await state(page))?.title
    const first = await device.open(`${deployment.app}/profile`, viewport)
    await expect.poll(() => titleOf(first)).toBe('Profil')
    const old = await stored(first)
    await first.close()
    await deployment.deploy('next')

    const page = await device.open(`${deployment.app}/profile`, viewport)
    await expect.poll(() => titleOf(page)).toBe('Profil')
    // Nobody touches anything.
    await expect.poll(() => titleOf(page), REPLACED).toBe('Profil versi berikutnya')
    const next = await stored(page)
    expect(next).not.toBe(old)
    // Also when this tab is loaded again right after that.
    const loadedAt = (await state(page))!.loadedAt
    await page.goto(`${deployment.app}/profile`)
    await expect.poll(async () => (await state(page))?.loadedAt ?? loadedAt).toBeGreaterThan(loadedAt)
    await expect.poll(() => titleOf(page)).toBe('Profil versi berikutnya')
    // Once, and the next time it is there from the start.
    const before = await state(page)
    expect(before?.reloads).toBe(1)
    await page.evaluate(() => {
      window.dispatchEvent(new Event('online'))
      navigator.serviceWorker.dispatchEvent(new Event('controllerchange'))
    })
    await new Promise((resolve) => setTimeout(resolve, 1000)) // nothing tells that it does nothing
    expect(await state(page)).toEqual(before)
    const again = await device.open(`${deployment.app}/profile`, viewport)
    await expect.poll(() => versionOf(again).catch(String)).toBe(next)
    await expect.poll(() => titleOf(again)).toBe('Profil versi berikutnya')
    expect((await state(again))?.reloads).toBe(0)
  } finally {
    await device.close()
  }
})

test('it becomes the new version also when that was in charge before the app could notice', async ({
  browser,
  deployment,
  problems,
  viewport,
}, testInfo) => {
  const device = await PlainBrowser.start(browser, testInfo.outputDir, problems)
  try {
    await device.signIn((await deployment.newUser('Budi')).api)
    const titleOf = (page: AnyPage) =>
      page.evaluate(() => document.querySelector('h1')?.textContent).catch(String)
    const first = await device.open(`${deployment.app}/profile`, viewport)
    await expect.poll(() => titleOf(first)).toBe('Profil')
    await stored(first)
    await first.close()
    await deployment.deploy('next')
    const page = await device.open(`${deployment.app}/profile`, viewport, () => {
      // The app starts to follow the versions once it has loaded: here not until the worker is replaced.
      const wait = (event: Event) => event.stopImmediatePropagation()
      window.addEventListener('load', wait)
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        window.removeEventListener('load', wait)
        setTimeout(() => window.dispatchEvent(new Event('load')))
      })
    })
    await expect.poll(() => titleOf(page), REPLACED).toBe('Profil versi berikutnya')
  } finally {
    await device.close()
  }
})

test('after a deploy, a page that is being used waits for the next page, and a book is left alone', async ({
  deployment,
  openAs,
  isMobile,
}) => {
  const book = await upload(deployment.root, sample())
  const first = await openAs(await deployment.newUser('Budi'))
  await first.goto(deployment.app)
  const old = await stored(first)
  const context = first.context()
  await first.close()
  await deployment.deploy('next')

  const reading = await context.newPage()
  const readerLoads = countLoads(reading)
  await reading.goto(`${deployment.app}/read/${book.id}`)
  await new Reader(reading, book, isMobile).painted(1)
  const page = await context.newPage()
  const loads = countLoads(page)
  await page.goto(`${deployment.app}/profile`)
  await page.getByLabel('Nama tampilan').fill('Budi yang belum disimpan')
  const isStored = () =>
    page.evaluate(async (old) => {
      const names = (await caches.keys()).filter((name) => name !== `agam-app-${old}`)
      return names.length === 1 && Boolean(await caches.match('/', { cacheName: names[0] }))
    }, old)
  await expect.poll(isStored, REPLACED).toBe(true)
  // Until both have been told that another worker is in charge, and have done what they do then.
  for (const one of [page, reading]) {
    await one.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange')))
    await one.waitForTimeout(500) // nothing tells that it does nothing
  }
  await expect(page.getByLabel('Nama tampilan')).toHaveValue('Budi yang belum disimpan')
  expect(loads).toHaveLength(1)
  expect(readerLoads).toHaveLength(1)
  expect(await versionOf(reading)).toBe(old)
  await go(page, 'Rak')
  await expect.poll(() => versionOf(page).catch(String)).not.toBe(old)
  await expect(heading(page, 'Rak')).toBeVisible()
  expect(readerLoads).toHaveLength(1)
})

/** The browser has thrown away one file of the app. */
const loseProfile = async (page: Page, version: string) =>
  expect(
    await page.evaluate(async (version) => {
      const cache = await caches.open(`agam-app-${version}`)
      let lost = 0
      for (const request of await cache.keys())
        if (request.url.includes('/ProfilePage-') && (await cache.delete(request))) lost++
      return lost
    }, version),
  ).toBe(1)

test('a copy that misses a file still opens without internet, with the books on the device', async ({
  openAs,
  newUser,
  newBook,
  isMobile,
  problems,
}) => {
  const first = await openAs(await newUser())
  const book = await newBook()
  await first.goto(`/books/${book.id}`)
  await first.getByRole('button', { name: /^Simpan untuk offline/ }).click()
  await expect(first.getByRole('button', { name: 'Hapus dari perangkat' })).toBeVisible()
  await loseProfile(first, await stored(first))
  const context = first.context()
  await context.setOffline(true)
  await first.close()
  const page = await context.newPage()
  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Buku offline' })).toContainText(book.title)
  await page.goto(`/read/${book.id}`)
  await new Reader(page, book, isMobile).painted(1)
  ignoreOffline(problems)
})

test('a copy that misses a file opens when the server has had its time to answer', async ({ openAs, newUser, slow }) => {
  const first = await openAs(await newUser())
  await first.goto(slow.app)
  await loseProfile(first, await stored(first))
  const context = first.context()
  await first.close()
  slow.delay = Infinity
  const page = await context.newPage()
  const start = Date.now()
  await page.goto(slow.app, { waitUntil: 'commit' })
  await expect(page.locator('#boot')).toBeAttached()
  const waited = Date.now() - start
  expect(waited).toBeGreaterThan(3500) // it did ask first
  expect(waited).toBeLessThan(10_000)
  await context.close()
})

test('a copy that misses a file is not used while the server answers, also when that no longer has the file', async ({
  deployment,
  openAs,
}) => {
  const first = await openAs(await deployment.newUser('Budi'))
  await first.goto(deployment.app)
  const old = await stored(first)
  const context = first.context()
  await loseProfile(first, old)
  await first.close()
  await deployment.deploy('next')
  const page = await context.newPage()
  await page.goto(`${deployment.app}/profile`)
  expect(await versionOf(page)).not.toBe(old)
  await expect(heading(page, 'Profil versi berikutnya')).toBeVisible()
})

/** The file of the app whose name starts like this now has other content. */
const damage = async (page: AnyPage, version: string, name: string, content: string) =>
  expect(
    await page.evaluate(
      async ({ version, name, content }) => {
        const cache = await caches.open(`agam-app-${version}`)
        const headers = { 'Content-Type': 'text/javascript' }
        const files = (await cache.keys()).filter(({ url }) => url.includes(`/assets/${name}-`) && url.endsWith('.js'))
        for (const file of files) await cache.put(file, new Response(content, { headers }))
        return files.length
      },
      { version, name, content },
    ),
    name,
  ).toBeGreaterThan(0)
const breakProgram = (page: Page, version: string) => damage(page, version, 'index', 'rusak(')

test('a copy that is damaged is replaced by "Muat ulang"', async ({ openAs, newUser, problems }) => {
  const page = await openAs(await newUser())
  await page.goto('/')
  const version = await stored(page)
  await breakProgram(page, version)
  await page.goto('/')
  await expect(page.getByText('Aplikasi gagal dimuat')).toBeVisible()
  await page.locator('#boot').getByRole('link', { name: 'Muat ulang' }).click()
  await expect(heading(page, 'Beranda')).toBeVisible()
  await stored(page)
  await page.goto('/')
  await expect(heading(page, 'Beranda')).toBeVisible()
  problems.splice(0) // the damaged program
})

test('a program that is empty is replaced by the button that comes when it takes long', async ({ openAs, newUser }) => {
  const page = await openAs(await newUser())
  await page.goto('/')
  const version = await stored(page)
  await damage(page, version, 'index', '')
  await page.goto('/')
  const boot = page.locator('#boot')
  await expect(boot.locator('progress')).toHaveJSProperty('value', 2)
  // As after 20 seconds.
  await boot.evaluate((screen) => screen.getAnimations({ subtree: true }).forEach((animation) => animation.finish()))
  await expect(page.getByText('Aplikasi gagal dimuat')).toBeHidden()
  await boot.getByRole('link', { name: 'Muat ulang' }).click()
  await expect(heading(page, 'Beranda')).toBeVisible()
  await stored(page)
  await page.goto('/')
  await expect(heading(page, 'Beranda')).toBeVisible()
})

test('a page that is damaged is replaced by its "Muat ulang", but not without internet', async ({
  openAs,
  newUser,
  problems,
}) => {
  const page = await openAs(await newUser())
  await page.goto('/')
  await damage(page, await stored(page), 'ProfilePage', 'rusak(')
  await page.goto('/profile')
  const failed = heading(page, 'Halaman gagal dimuat')
  const reload = page.getByRole('button', { name: 'Muat ulang' })
  await expect(failed).toBeVisible()
  await page.context().setOffline(true)
  await Promise.all([page.waitForEvent('load'), reload.click()])
  await expect(badge(page)).toBeVisible()
  await expect(failed).toBeVisible()
  await page.goto('/')
  await expect(page.getByText('Belum ada buku offline')).toBeVisible()
  await page.context().setOffline(false)
  await page.goto('/profile')
  await expect(failed).toBeVisible()
  await reload.click()
  await expect(heading(page, 'Profil')).toBeVisible()
  await stored(page)
  await page.goto('/profile')
  await expect(heading(page, 'Profil')).toBeVisible()
  problems.splice(0) // the damaged page, and the internet
})

for (const [what, file, title, button] of [
  ['page', 'ProfilePage', 'Halaman gagal dimuat', '#main button'],
  ['program', 'index', 'Aplikasi gagal dimuat', '#boot a'],
] as const)
  test(`"Muat ulang" of a damaged ${what} leaves the next version alone, which is just being stored`, async ({
    browser,
    deployment,
    problems,
    viewport,
  }, testInfo) => {
    const slow = await SlowServer.start(deployment.app)
    const device = await PlainBrowser.start(browser, testInfo.outputDir, problems)
    try {
      await device.signIn((await deployment.newUser('Budi')).api)
      const titleOf = (page: AnyPage) =>
        page
          .evaluate(() => document.querySelector('h1, #boot[data-failed] .boot-failed b')?.textContent)
          .catch(String)
      const first = await device.open(slow.app, viewport)
      await expect.poll(() => titleOf(first)).toBe('Beranda')
      const old = await stored(first)
      await damage(first, old, file, 'rusak(')
      await first.close()
      await deployment.deploy('next')
      slow.delay = 150 // so that it takes a while
      const page = await device.open(`${slow.app}/profile`, viewport)
      await expect.poll(() => titleOf(page)).toBe(title)
      /** How much of the next version is there: the number of files, or everything. */
      const next = (page: AnyPage) =>
        page.evaluate(async (old) => {
          const cacheName = (await caches.keys()).find((name) => name !== `agam-app-${old}`)
          if (!cacheName) return 0
          if (await caches.match('/', { cacheName })) return 1000
          return (await (await caches.open(cacheName)).keys()).length
        }, old)
      await expect.poll(() => next(page)).toBeGreaterThan(20)
      expect(await next(page), 'the test was too late').toBeLessThan(300)
      await page.evaluate((button) => {
        const buttons = [...document.querySelectorAll<HTMLElement>(button)]
        buttons.find(({ textContent }) => textContent === 'Muat ulang')!.click()
      }, button)
      await expect.poll(() => titleOf(page)).toBe('Profil versi berikutnya')
      await inCharge(page)
      await slow.stop()
      await deployment.stop()
      const offline = await device.open(`${slow.app}/profile`, viewport)
      await expect.poll(() => titleOf(offline)).toBe('Profil versi berikutnya')
    } finally {
      await device.close()
      await slow.stop()
    }
    problems.splice(0) // the damaged file
  })

test('with nothing on the device, a server that never answers does not keep the page waiting', async ({
  openAs,
  newUser,
  problems,
  slow,
}) => {
  const page = await openAs(await newUser())
  await page.goto(slow.app)
  await stored(page)
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name)
  })
  slow.delay = Infinity
  const answer = await page.goto(`${slow.app}/shelves?a=b#bagian`)
  expect(answer!.fromServiceWorker()).toBe(true)
  await expect(heading(page, 'Server belum menjawab')).toBeVisible()
  const colours = () =>
    page.evaluate(() => [document.documentElement, document.querySelector('button')!].map((part) => getComputedStyle(part).backgroundColor))
  const [light, dark] = [
    ['rgb(253, 254, 253)', 'rgb(16, 97, 77)'],
    ['rgb(24, 29, 27)', 'rgb(129, 216, 187)'],
  ]
  await page.emulateMedia({ colorScheme: 'light' })
  expect(await colours()).toEqual(light)
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await colours()).toEqual(dark)
  slow.recover()
  await page.getByRole('button', { name: 'Muat ulang' }).click()
  await expect(heading(page, 'Rak')).toBeVisible()
  expect(page.url()).toBe(`${slow.app}/shelves?a=b#bagian`)
  await stored(page)
  // What the policy of that page blocks stays in it.
  const others = problems.filter((problem) => !/504/.test(problem))
  problems.splice(0, problems.length, ...others)
})

test('the next version also reaches a device on which the app does not start', async ({ deployment, openAs, problems }) => {
  const page = await openAs(await deployment.newUser('Budi'))
  await page.goto(deployment.app)
  const old = await stored(page)
  await breakProgram(page, old)
  await deployment.deploy('next')
  await page.goto(`${deployment.app}/profile`)
  await expect(page.getByText('Aplikasi gagal dimuat')).toBeVisible()
  // The browser looks for it, without any help of the app.
  const complete = () =>
    page.evaluate(async (old) => {
      for (const cacheName of await caches.keys())
        if (cacheName !== `agam-app-${old}` && (await caches.match('/', { cacheName }))) return true
      return false
    }, old)
  await expect.poll(complete, REPLACED).toBe(true)
  await expect(async () => {
    await page.goto(`${deployment.app}/profile`)
    await expect(heading(page, 'Profil versi berikutnya')).toBeVisible({ timeout: 3000 })
  }).toPass(REPLACED)
  problems.splice(0) // the damaged program
})

test('new headers of the same version reach the device', async ({ deployment, openAs }) => {
  const page = await openAs(await deployment.newUser('Budi'))
  await page.goto(deployment.app)
  await stored(page)
  await deployment.deploy('current', { R2_ENDPOINT: 'http://127.0.0.1:9' })
  await page.goto(deployment.app)
  const policy = () =>
    page.evaluate(async () => (await caches.match('/'))?.headers.get('Content-Security-Policy') ?? '')
  await expect.poll(policy).toContain('http://127.0.0.1:9')
  const answer = await page.goto(deployment.app)
  expect(answer!.fromServiceWorker()).toBe(true)
  expect(answer!.headers()['content-security-policy']).toContain('http://127.0.0.1:9')
})

test('only pages of the app come from the device, with their whole address', async ({ openAs, newUser }) => {
  const page = await openAs(await newUser())
  await page.goto('/')
  await stored(page)
  const notices = await page.goto('/THIRD_PARTY_NOTICES.txt')
  expect(notices!.headers()['content-type']).toContain('text/plain')
  const health = await page.goto('/healthz')
  expect(health!.headers()['content-type']).toContain('json')
  await page.goto('/catalog?q=tidak-ada#bagian')
  await expect(page.getByRole('searchbox').filter({ visible: true }).first()).toHaveValue('tidak-ada')
  expect(new URL(page.url()).hash).toBe('#bagian')
})

test('it is switched off by a server that is slow', async ({ browser, deployment, problems, viewport }, testInfo) => {
  const slow = await SlowServer.start(deployment.app)
  const device = await PlainBrowser.start(browser, testInfo.outputDir, problems)
  try {
    await device.signIn((await deployment.newUser('Budi')).api)
    const titleOf = (page: AnyPage) => page.evaluate(() => document.querySelector('h1')?.textContent).catch(String)
    const page = await device.open(slow.app, viewport)
    await expect.poll(() => titleOf(page)).toBe('Beranda')
    await stored(page)
    await deployment.deploy('current', { SERVICE_WORKER: 'off' })
    slow.delay = 3000
    await page.goto(`${slow.app}/shelves`)
    await expect.poll(() => workersAndCaches(page), REPLACED).toEqual({ workers: 0, caches: [] })
    slow.delay = 0
    await page.goto(`${slow.app}/catalog`)
    await expect.poll(() => titleOf(page)).toBe('Katalog')
    expect(await workersAndCaches(page)).toEqual({ workers: 0, caches: [] })
  } finally {
    await device.close()
    await slow.stop()
  }
})
