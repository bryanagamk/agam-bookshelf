import { expect, test } from '../support/test.ts'

test('a wrong password is refused, the right one opens the page that was asked for', async ({
  page,
  newUser,
}) => {
  const user = await newUser()
  await page.goto('/shelves')
  await expect(page.getByRole('heading', { name: 'Masuk' })).toBeVisible()

  const password = page.getByLabel('Kata sandi', { exact: true })
  await page.getByLabel('Email').fill(user.email)
  await password.fill('bukan-kata-sandinya')
  await page.getByRole('button', { name: 'Masuk' }).click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'Email atau kata sandi salah.' }),
  ).toBeVisible()
  await expect(password).toBeFocused()

  await password.fill(user.password)
  await password.press('Enter')
  await expect(page).toHaveURL('/shelves')
  await expect(page.getByRole('heading', { name: 'Rak', level: 1 })).toBeVisible()
})

test('logging out ends the session, also on the server', async ({ openAs, newUser, isMobile }) => {
  const user = await newUser()
  const page = await openAs(user)
  await page.goto('/')
  await page.getByRole('button', { name: isMobile ? 'Akun dan tema' : `Akun ${user.name}` }).click()
  await page.getByRole('menuitem', { name: 'Keluar' }).click()
  await expect(page.getByRole('heading', { name: 'Masuk' })).toBeVisible()

  await page.goto('/shelves')
  await expect(page.getByRole('heading', { name: 'Masuk' })).toBeVisible()
  // The same cookie outside of the browser, which has deleted it.
  expect((await user.api.get('/api/auth/me')).status()).toBe(401)
})
