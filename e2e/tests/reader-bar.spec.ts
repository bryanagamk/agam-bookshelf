// The controls of the reader at the widths of tablets, with a mouse and (project `mobile`) by touch.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { json } from '../support/library.ts'
import { Reader } from '../support/reader.ts'
import { expect, test } from '../support/test.ts'

const WITH_OUTLINE = readFileSync(new URL('../../testdata/pdf/with-outline.pdf', import.meta.url))
const PAGES = 6
const LONG_TITLE = 'Sejarah Panjang Perpustakaan Nusantara dari Masa ke Masa, Jilid Kedua: Edisi Lengkap'

const CONTROLS = [
  'Kembali ke detail buku',
  'Daftar isi',
  'Halaman sebelumnya',
  `Lompat ke halaman, dari ${PAGES}`,
  'Halaman berikutnya',
  'Perkecil',
  'Perbesar',
  'Tampilan',
  'Bookmark halaman ini',
  'Anotasi',
  'Mode fokus',
]

/** In the browser: what is wrong with the layout of the bar. */
function layoutProblems(bar: Element, touch: boolean): string[] {
  const problems: string[] = []
  const nameOf = (item: Element) => item.getAttribute('aria-label') ?? item.textContent!
  const controls = [...bar.querySelectorAll('button, a, input')]
  // Texts must not lie below a control either.
  const items = [...controls, ...bar.querySelectorAll('output, p, form > span')]
  const boxes = items.map((item) => item.getBoundingClientRect())
  const area = bar.getBoundingClientRect()

  items.forEach((item, i) => {
    const box = boxes[i]
    const name = nameOf(item)
    if (box.left < area.left || box.right > area.right || box.top < area.top || box.bottom > area.bottom) {
      problems.push(`${name} is outside of the bar`)
    }
    if (item.localName !== 'p' && item.scrollWidth > item.clientWidth + 1 && item.clientWidth > 0) {
      problems.push(`${name} is cut off`)
    }
    for (let j = i + 1; j < items.length; j++) {
      const other = boxes[j]
      const width = Math.min(box.right, other.right) - Math.max(box.left, other.left)
      const height = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top)
      if (width > 0.5 && height > 0.5) problems.push(`${name} overlaps ${nameOf(items[j])}`)
    }
  })
  for (const control of controls) {
    const { left, right, top, bottom, width, height } = control.getBoundingClientRect()
    const [x, y] = [(left + right) / 2, (top + bottom) / 2]
    // A click close to any edge must arrive as well as one in the middle. A disabled control lets it
    // through; those at the first page are enabled at the last one and the other way round.
    const points = [[x, y], [left + 2, y], [right - 2, y], [x, top + 2], [x, bottom - 2]]
    for (const [px, py] of control.matches(':disabled') ? [] : points) {
      const hit = document.elementFromPoint(px, py)
      if (!hit || !control.contains(hit)) problems.push(`${nameOf(control)} is covered at ${px}, ${py}`)
    }
    if (touch && Math.min(width, height) < 44) {
      problems.push(`${nameOf(control)} is only ${width} × ${height} px`)
    }
  }
  if (document.documentElement.scrollWidth > innerWidth) problems.push('the page is wider than the screen')
  return problems
}

async function expectGoodLayout(page: Page, touch: boolean, when: string) {
  const bar = page.getByRole('group', { name: 'Kontrol pembaca' })
  for (const name of CONTROLS) {
    await expect.soft(bar.getByLabel(name, { exact: true }), `${name}, ${when}`).toBeVisible()
  }
  expect.soft(await bar.evaluate(layoutProblems, touch), when).toEqual([])
}

for (const [width, height] of [
  [768, 1024],
  [1024, 768],
]) {
  test(`all controls fit next to each other at ${width} px`, async ({
    openAs,
    newUser,
    newBook,
    librarian,
    isMobile,
  }) => {
    // The comment at the end makes it another file for the server.
    const pdf = Buffer.concat([WITH_OUTLINE, Buffer.from(`\n% ${randomUUID()}\n`)])
    const words = Array.from({ length: PAGES }, () => [])
    const book = await newBook({ title: 'Outline Sample', pdf, words })
    await json(await librarian.patch(`/api/books/${book.id}`, { data: { title: LONG_TITLE } }))
    const page = await openAs(await newUser())
    await page.setViewportSize({ width, height })
    const reader = new Reader(page, book, false) // the bar of wide screens, also on a tablet
    await reader.open()
    await reader.expectAt(1)
    await expect(page.getByRole('group', { name: 'Kontrol pembaca' })).toContainText(LONG_TITLE)
    await expectGoodLayout(page, isMobile, 'at first')

    // Not only there, but also of use: with real clicks, which fail on something that is covered.
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('Daftar isi').click()
    const outline = page.getByRole('navigation', { name: 'Daftar isi' })
    await outline.getByRole('button').last().click()
    await reader.expectAt(PAGES)
    await expectGoodLayout(page, isMobile, 'with the outline open')
    const back = await button('Kembali ke hlm. 1').boundingBox()
    expect(back!.x).toBeGreaterThanOrEqual(0)
    expect(back!.x + back!.width).toBeLessThanOrEqual(width)

    await button('Anotasi').click()
    await expect(page.getByRole('tabpanel')).toBeVisible()
    await expect(outline, 'two panels would leave no room for the page').toBeHidden()
    await expectGoodLayout(page, isMobile, 'with the annotations open')

    await button('Tampilan').click()
    const settings = (await page.getByRole('dialog', { name: 'Tampilan' }).boundingBox())!
    expect(settings.x).toBeGreaterThanOrEqual(0)
    expect(settings.x + settings.width).toBeLessThanOrEqual(width)
    expect(settings.y + settings.height).toBeLessThanOrEqual(height)
    await page.keyboard.press('Escape')

    await button('Bookmark halaman ini').click()
    await expect(button('Bookmark halaman ini')).toHaveAttribute('aria-pressed', 'true')
    await button('Mode fokus').click()
    await expect(button('Keluar dari mode fokus')).toBeAttached()
  })
}
