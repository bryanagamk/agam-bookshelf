// The app on the device, and what tells about it.
import { expect, type Page } from '@playwright/test'

/** A page of Playwright, or of support/plain-browser.ts. */
export type AnyPage = Pick<Page, 'evaluate'>

export const badge = (page: Page) => page.getByRole('status').filter({ hasText: 'Offline' })

export const versionOf = (page: AnyPage) =>
  page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="agam-build"]')!.content)

/** What there is of the app on this device. */
const stateOf = (page: AnyPage, cacheName: string) =>
  page.evaluate(async (cacheName) => {
    const registration = await navigator.serviceWorker.getRegistration()
    const files: Record<string, number> = {}
    for (const name of await caches.keys())
      files[name] = (await (await caches.open(name)).keys()).length
    return {
      isControlled: Boolean(navigator.serviceWorker.controller),
      isComplete: Boolean(await caches.match('/', { cacheName })),
      installing: registration?.installing?.state,
      waiting: registration?.waiting?.state,
      active: registration?.active?.state,
      files,
    }
  }, cacheName)

/** Until all of this version is on the device and its service worker answers for the page. */
export async function stored(page: AnyPage, version?: string): Promise<string> {
  const build = version ?? (await versionOf(page))
  // A text, because it says all of the state when it fails.
  await expect
    .poll(async () => {
      const state = await stateOf(page, `agam-app-${build}`)
      return state.isControlled && state.isComplete ? 'stored' : JSON.stringify(state)
    })
    .toBe('stored')
  return build
}

/** What Chromium needs at most to replace a worker: it ends the old one after 30 seconds without work. */
export const REPLACED = { timeout: 60_000 }

/**
 * Until the worker of the version that is `stored` is the one that answers. Before that a page of that
 * version can be there too, from the server. Only looks: asking the old worker would keep it busy, and
 * Chromium replaces it when it has nothing to do.
 */
export const inCharge = (page: AnyPage) =>
  expect
    .poll(
      () =>
        page
          .evaluate(async () => {
            const { installing, waiting, active } = (await navigator.serviceWorker.getRegistration())!
            return `${installing?.state} ${waiting?.state} ${active?.state}`
          })
          .catch(String),
      REPLACED,
    )
    .toBe('undefined undefined activated')

/** The service workers and the caches on this device. A page that is still loading has none to tell. */
export const workersAndCaches = (page: AnyPage) =>
  page
    .evaluate(async () => ({
      workers: (await navigator.serviceWorker.getRegistrations()).length,
      caches: await caches.keys(),
    }))
    .catch(String)

export const menu = (page: Page, name: string, isMobile: boolean) =>
  page.getByRole('button', { name: isMobile ? 'Akun dan tema' : `Akun ${name}` }).click()
