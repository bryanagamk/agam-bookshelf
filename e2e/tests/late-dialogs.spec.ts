// Dialogs and menus whose code is loaded after the page, and could not be (AB-067). Chromium remembers
// a module that failed until the page is loaded anew, so only a real browser shows whether pressing
// again really asks again.
import type { Browser, Page } from '@playwright/test'
import { Deployment } from '../support/deployment.ts'
import { ignoreOffline, watch } from '../support/guard.ts'
import type { User } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

/** Without a service worker, which would have the files on the device. */
async function openPlain(browser: Browser, user: User, problems: string[]) {
  const context = await browser.newContext({
    storageState: await user.api.storageState(),
    serviceWorkers: 'block',
  })
  await watch(context, problems)
  return context.newPage()
}

const alert = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text })
const cards = (page: Page) => page.getByRole('region', { name: /^Notifikasi/ }).getByRole('listitem')
const FAILED =
  'Bagian ini gagal dimuat. Periksa koneksi internet Anda lalu coba lagi, atau muat ulang halaman ini.'

/**
 * Answers 404 for these files, as after a deploy, until `restore`. `requests`: how often it did.
 * `restore` does not use `unroute`: a request that is on its way at that moment is then never answered,
 * and the page waits for it forever.
 */
async function lose(page: Page, files: RegExp) {
  const requests: string[] = []
  let isLost = true
  await page.route(files, (route) => {
    if (!isLost) return route.continue()
    requests.push(route.request().url())
    return route.fulfill({ status: 404 })
  })
  return {
    requests,
    restore: () => {
      isLost = false
    },
  }
}

interface Case {
  path: string
  heading: string
  file: RegExp
  button: string
  dialog: string
  /** What the user has typed or chosen, and whether it is still there. */
  before?: (page: Page) => Promise<void>
  after?: (page: Page) => Promise<void>
}
const search = (page: Page) => page.getByRole('searchbox').filter({ visible: true })
const CASES: Record<string, Case> = {
  achievements: {
    path: '/achievements',
    heading: 'Pencapaian',
    file: /\/assets\/GoalDialog-.*\.js$/,
    button: 'Ubah target harian',
    dialog: 'Target harian',
  },
  users: {
    path: '/admin/users',
    heading: 'Pengguna',
    file: /\/assets\/UserDialog-.*\.js$/,
    button: 'Tambah pengguna',
    dialog: 'Tambah pengguna',
  },
  invitations: {
    path: '/admin/users',
    heading: 'Pengguna',
    file: /\/assets\/InviteDialog-.*\.js$/,
    button: 'Undang',
    dialog: 'Undang pembaca',
  },
  annotations: {
    path: '/annotations',
    heading: 'Anotasi',
    file: /\/assets\/ImportDialog-.*\.js$/,
    button: 'Import',
    dialog: 'Import anotasi',
    before: (page) => search(page).fill('kata yang dicari'),
    after: (page) => expect(search(page)).toHaveValue('kata yang dicari'),
  },
}

for (const [name, { path, heading, file, button, dialog, before, after }] of Object.entries(CASES))
  test(`a dialog that cannot be loaded leaves the page alone, and comes when pressed again: ${name}`, async ({
    browser,
    newUser,
    problems,
  }) => {
    const page = await openPlain(browser, await newUser('admin'), problems)
    const lost = await lose(page, file)
    await page.goto(path)
    // In the background, where nobody waits for it.
    await expect.poll(() => lost.requests.length).toBe(1)
    const title = page.getByRole('heading', { name: heading, level: 1, exact: true })
    await expect(title).toBeVisible()
    await before?.(page)
    const opener = page.getByRole('button', { name: button, exact: true })
    for (const messages of [1, 2]) {
      const asked = lost.requests.length
      await opener.click()
      await expect(cards(page)).toHaveCount(messages)
      await expect(alert(page, FAILED)).toHaveCount(1)
      expect(lost.requests.length).toBeGreaterThan(asked)
      await expect(opener).toBeFocused()
      await expect(title).toBeVisible()
    }
    lost.restore()
    await opener.click()
    await expect(page.getByRole('dialog', { name: dialog })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await after?.(page)
    await page.context().close()
  })

test('a menu, and a file that it shares with others, are asked for again too', async ({
  browser,
  newUser,
  problems,
}) => {
  const page = await openPlain(browser, await newUser('admin'), problems)
  const lost = await lose(page, /\/assets\/(UserActions|dropdown-menu)-.*\.js$/)
  await page.goto('/admin/users')
  // Not the first item of any list: there may be invitations of other tests above.
  const opener = page.getByRole('list', { name: 'Pengguna' }).getByRole('button').first()
  await opener.click()
  await expect(alert(page, 'Menu gagal dimuat.')).toHaveCount(1)
  await expect(opener).toBeFocused()
  lost.restore()
  await opener.click()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.context().close()
})

test('pressing again is not answered by a request of before that fails later', async ({
  browser,
  newUser,
  problems,
}) => {
  const page = await openPlain(browser, await newUser('admin'), problems)
  let isLost = true
  let fail = () => {}
  const failing = new Promise<void>((resolve) => (fail = resolve))
  await page.route(/\/assets\/(UserActions|dropdown-menu)-.*\.js$/, async (route) => {
    if (!isLost) return route.continue()
    if (route.request().url().includes('/dropdown-menu-')) await failing
    await route.fulfill({ status: 404 })
  })
  await page.goto('/admin/users')
  const opener = page.getByRole('list', { name: 'Pengguna' }).getByRole('button').first()
  await opener.click()
  await expect(alert(page, 'Menu gagal dimuat.')).toHaveCount(1)
  isLost = false
  await opener.click()
  await expect(opener).toHaveAttribute('aria-expanded', 'true')
  fail()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.context().close()
})

test('without internet the message says so, and the dialog comes when it is back', async ({
  browser,
  newUser,
  problems,
}) => {
  const page = await openPlain(browser, await newUser('admin'), problems)
  const lost = await lose(page, /\/assets\/UserDialog-.*\.js$/)
  await page.goto('/admin/users')
  await expect.poll(() => lost.requests.length).toBe(1)
  lost.restore()
  // Everything else has to be there. A route turns the cache of the browser off, so an import() asks for
  // the files once more after they were downloaded, and Chromium would remember that this failed.
  await page.waitForLoadState('networkidle')
  ignoreOffline(problems)
  await page.context().setOffline(true)
  const opener = page.getByRole('button', { name: 'Tambah pengguna' })
  await opener.click()
  await expect(
    alert(
      page,
      'Bagian ini gagal dimuat karena tidak ada internet. Coba lagi setelah tersambung.',
    ),
  ).toHaveCount(1)
  await page.context().setOffline(false)
  await opener.click()
  await expect(page.getByRole('dialog', { name: 'Tambah pengguna' })).toBeVisible()
  await page.context().close()
})

test('after a deploy that took the dialog away, the next page brings the new version', async ({
  browser,
  playwright,
  problems,
}, testInfo) => {
  const deployment = await Deployment.start(playwright, testInfo.parallelIndex, testInfo.outputDir)
  try {
    // `problems` is not watched: the server is away for a moment.
    const page = await openPlain(browser, await deployment.newUser('Ani', 'admin'), [])
    const file = /\/assets\/UserDialog-.*\.js$/
    const lost = await lose(page, file)
    await page.goto(`${deployment.app}/admin/users`)
    await expect.poll(() => lost.requests.length).toBe(1)
    await deployment.deploy('next')
    lost.restore()
    const loads: string[] = []
    page.on('load', () => loads.push(page.url()))
    const checked = page.waitForResponse(`${deployment.app}/`)
    const gone = page.waitForResponse(file)
    await page.getByRole('button', { name: 'Tambah pengguna' }).click()
    expect((await gone).status()).toBe(404)
    await expect(alert(page, FAILED)).toHaveCount(1)
    await (await checked).finished()
    // Not while the user is on the page.
    expect(loads).toEqual([])
    await page
      .getByRole('navigation')
      .getByRole('link', { name: 'Rak', exact: true })
      .filter({ visible: true })
      .click()
    await expect.poll(() => loads).toEqual([`${deployment.app}/shelves`])
    await page.goto(`${deployment.app}/admin/users`)
    await page.getByRole('button', { name: 'Tambah pengguna' }).click()
    await expect(page.getByRole('dialog', { name: 'Tambah pengguna' })).toBeVisible()
    await page.context().close()
  } finally {
    await deployment.dispose()
  }
  expect(problems).toEqual([])
})
