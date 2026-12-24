import { stage } from '../harness/env.ts'
import { unique } from '../support/library.ts'
import { expect, test } from '../support/test.ts'

test('somebody who was invited creates an account; the link works once', async ({
  openAs,
  newUser,
  page,
}) => {
  const [email, label, name] = [`${unique('undangan')}@e2e.test`, unique('teman'), unique('Dewi')]
  const admin = await openAs(await newUser('admin'))
  await admin.goto('/admin/users')
  await admin.getByRole('button', { name: 'Undang', exact: true }).click()
  const dialog = admin.getByRole('dialog')
  await dialog.getByLabel('Untuk siapa').fill(label)
  await dialog.getByRole('button', { name: 'Buat link' }).click()
  const text = dialog.getByText(`${stage().app}/invite#`)
  const link = (await text.innerText()).trim()
  await dialog.getByRole('button', { name: 'Selesai' }).click()
  const open = admin.getByRole('listitem').filter({ hasText: label })
  await expect(open).toContainText('Berlaku sampai')

  await page.goto(link)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Nama').fill(name)
  await page.getByLabel('Kata sandi', { exact: true }).fill(unique('sandi-'))
  await page.getByRole('button', { name: 'Buat akun' }).click()
  await expect(page.getByRole('heading', { name: 'Katalog' })).toBeVisible()
  expect(new URL(page.url()).hash).toBe('')
  expect(await (await page.request.get('/api/auth/me')).json()).toMatchObject({
    email,
    display_name: name,
    role: 'reader',
  })
  await expect(page.getByRole('region', { name: 'Saran keamanan' })).toHaveCount(0)

  await admin.reload()
  await expect(
    admin.getByRole('list', { name: 'Pengguna' }).getByRole('listitem').filter({ hasText: email }),
  ).toContainText(name)
  await expect(open).toHaveCount(0)

  await page.context().clearCookies()
  await page.goto('about:blank')
  await page.goto(link)
  await expect(page.getByRole('heading', { name: 'Undangan tidak berlaku' })).toBeVisible()
})
