// The app on the device, and what tells about it.
import { expect, type Page } from '@playwright/test'

export const badge = (page: Page) => page.getByRole('status').filter({ hasText: 'Offline' })

export const versionOf = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="agam-build"]')!.content)

/** Until all of this version is on the device and its service worker answers for the page. */
export async function stored(page: Page, version?: string): Promise<string> {
  const build = version ?? (await versionOf(page))
  await expect
    .poll(() =>
      page.evaluate(
        async (cacheName) =>
          Boolean(navigator.serviceWorker.controller) &&
          Boolean(await caches.match('/', { cacheName })),
        `agam-app-${build}`,
      ),
    )
    .toBe(true)
  return build
}

export const menu = (page: Page, name: string, isMobile: boolean) =>
  page.getByRole('button', { name: isMobile ? 'Akun dan tema' : `Akun ${name}` }).click()
