// The app on the device, and what tells about it.
import { expect, type Page } from '@playwright/test'

export const badge = (page: Page) => page.getByRole('status').filter({ hasText: 'Offline' })

export const versionOf = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="agam-build"]')!.content)

/** What there is of the app on this device. */
const stateOf = (page: Page, cacheName: string) =>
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
export async function stored(page: Page, version?: string): Promise<string> {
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

export const menu = (page: Page, name: string, isMobile: boolean) =>
  page.getByRole('button', { name: isMobile ? 'Akun dan tema' : `Akun ${name}` }).click()
