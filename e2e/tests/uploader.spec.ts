// The name of who uploaded a book, on its page (AB-069).
import type { Page } from '@playwright/test'
import { json, sample, unique, upload, type User } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

const uploader = (page: Page) =>
  page.getByRole('term').filter({ hasText: 'Diunggah oleh' }).locator('xpath=following-sibling::dd')

test('everybody who sees a book is told who uploaded it, until that account is deleted', async ({
  openAs,
  newUser,
  root,
}) => {
  // As long as a name can be, without a place to break it.
  const name = unique('N'.repeat(42))
  const [owner, other, reader, admin] = [
    await newUser('contributor', name),
    await newUser('contributor'),
    await newUser('reader'),
    await newUser('admin'),
  ]
  const [open, secret] = [
    await upload(owner.api, sample()),
    await upload(owner.api, sample(), undefined, true),
  ]
  const uploaderFor = async (user: User, id: number) =>
    (await json<{ uploader: unknown }>(await user.api.get(`/api/books/${id}`))).uploader
  const show = async (page: Page, book: typeof open) => {
    await page.goto(`/books/${book.id}`)
    await expect(page.getByRole('heading', { name: book.title, level: 1 })).toBeVisible()
  }

  const mine = await openAs(owner)
  for (const book of [open, secret]) {
    await show(mine, book)
    await expect(uploader(mine)).toHaveText('Anda')
    await expect(mine.getByRole('main').getByText(name)).toHaveCount(0)
    // Nothing else about the account in the answer.
    expect(await uploaderFor(owner, book.id)).toEqual({ display_name: name, is_you: true })
  }
  await expect(mine.getByText('Hanya terlihat oleh Anda dan admin')).toBeVisible()

  for (const user of [other, reader, admin]) {
    const page = await openAs(user)
    await show(page, open)
    await expect(uploader(page)).toHaveText(name)
    await expect(uploader(page).getByRole('link')).toHaveCount(0)
    expect(await uploaderFor(user, open.id)).toEqual({ display_name: name, is_you: false })

    await page.setViewportSize({ width: 320, height: 640 })
    const box = (await uploader(page).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(320)
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(scrollWidth).toBeLessThanOrEqual(320)

    if (user === admin) {
      await show(page, secret)
      await expect(uploader(page)).toHaveText(name)
      continue
    }
    await page.goto(`/books/${secret.id}`)
    await expect(page.getByRole('heading', { name: 'Buku tidak ditemukan' })).toBeVisible()
    await expect(page.getByText(name)).toHaveCount(0)
    const [hidden, missing] = [
      await user.api.get(`/api/books/${secret.id}`),
      await user.api.get('/api/books/999999999'),
    ]
    expect([hidden.status(), await hidden.text()]).toEqual([404, await missing.text()])
  }

  expect((await root.delete(`/api/users/${owner.id}`)).status()).toBe(204)
  for (const [user, book] of [
    [reader, open],
    [admin, open],
    [admin, secret],
  ] as const) {
    const page = await openAs(user)
    await show(page, book)
    await expect(page.getByText('Ukuran PDF')).toBeVisible()
    await expect(page.getByText('Diunggah oleh')).toHaveCount(0)
    expect(await uploaderFor(user, book.id)).toBeNull()
  }
})
