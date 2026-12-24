import { expect, type Locator, type Page } from '@playwright/test'
import type { Book } from './library.ts'

/** The reader, on wide screens and on phones. */
export class Reader {
  readonly page: Page
  readonly book: Book
  private readonly isMobile: boolean

  constructor(page: Page, book: Book, isMobile: boolean) {
    this.page = page
    this.book = book
    this.isMobile = isMobile
  }

  async open(): Promise<void> {
    await this.page.goto(`/read/${this.book.id}`)
    await expect(this.position).toBeAttached()
  }

  sheet(number: number): Locator {
    return this.page.getByRole('group', { name: `Halaman ${number}`, exact: true })
  }

  /** Until the page is painted and its text can be selected. */
  async painted(number: number): Promise<void> {
    await expect(this.sheet(number)).toHaveAttribute('aria-busy', 'false')
    await expect(this.sheet(number)).toHaveAttribute('data-text-layer-status', /ready|empty/)
  }

  /** On phones it may be hidden, but it is always there. */
  private get position(): Locator {
    return this.isMobile
      ? this.page.getByRole('button', { name: /^Halaman \d+ dari/, includeHidden: true })
      : this.page.getByRole('textbox', { name: /^Lompat ke halaman/ })
  }

  async expectAt(number: number): Promise<void> {
    if (this.isMobile) {
      await expect(this.position).toHaveAccessibleName(
        `Halaman ${number} dari ${this.book.words.length}. Lompat ke halaman`,
      )
    } else await expect(this.position).toHaveValue(String(number))
    await this.painted(number)
  }

  async goTo(number: number): Promise<void> {
    if (this.isMobile) {
      await this.showControls()
      await this.position.click()
      const field = this.page.getByRole('textbox', { name: /^Nomor halaman/ })
      await field.fill(String(number))
      await field.press('Enter')
    } else {
      await this.position.fill(String(number))
      await this.position.press('Enter')
    }
    await this.expectAt(number)
  }

  /** A tap on the page shows them on phones; on wide screens they are always there. */
  async showControls(): Promise<void> {
    if (!this.isMobile) return
    const controls = this.page.getByRole('group', { name: 'Kontrol pembaca', includeHidden: true })
    if ((await controls.getAttribute('data-visible')) === 'true') return
    // Between two lines at the bottom, where the tests mark nothing.
    await this.page.getByRole('region', { name: 'Isi dokumen' }).tap({ position: { x: 180, y: 600 } })
    await expect(controls).toHaveAttribute('data-visible', 'true')
  }

  /** Where these words are on the screen, both included. */
  boxOf(page: number, first: number, last: number) {
    return this.sheet(page).evaluate(measure, { first, last, select: false })
  }

  /** Selects words like the browser does it, with the mouse where there is one. */
  async select(page: number, first: number, last: number): Promise<void> {
    await this.painted(page)
    if (this.isMobile) {
      await this.sheet(page).evaluate(measure, { first, last, select: true })
      return
    }
    const box = await this.boxOf(page, first, last)
    const y = box.y + box.height / 2
    await this.page.mouse.move(box.x + 1, y)
    await this.page.mouse.down()
    await this.page.mouse.move(box.x + box.width - 1, y, { steps: 8 })
    await this.page.mouse.up()
  }

  /** The text of these words, as the highlight must quote it. */
  quote(page: number, first: number, last: number): string {
    return this.book.words[page - 1]
      .slice(first, last + 1)
      .map(({ text }) => text)
      .join(' ')
  }

  /** The buttons that belong to selected text. */
  get selectionBar(): Locator {
    return this.page.getByRole('group', { name: 'Teks terpilih' })
  }

  /** A highlight on the page, by what it quotes. */
  mark(quote: string): Locator {
    return this.page.getByRole('button', { name: new RegExp(`^Highlight.*: ${escape(quote)}$`) })
  }

  /** The highlight must cover these words, and nothing else. */
  async expectMarkOn(page: number, first: number, last: number): Promise<void> {
    await this.painted(page)
    const mark = this.mark(this.quote(page, first, last))
    await expect(async () => {
      const [actual, words] = [await mark.boundingBox(), await this.boxOf(page, first, last)]
      if (!actual) throw new Error('the highlight is not on the screen')
      expect(Math.abs(actual.x - words.x)).toBeLessThan(2)
      expect(Math.abs(actual.x + actual.width - words.x - words.width)).toBeLessThan(2)
      // The box of a line is not as high as that of its letters, so compare the middle.
      const middle = actual.y + actual.height / 2 - words.y - words.height / 2
      expect(Math.abs(middle)).toBeLessThan(words.height / 3)
    }).toPass({ timeout: 20_000 })
  }

  /** Opens the menu of a highlight, the way a finger or the mouse does it. */
  async openMark(quote: string): Promise<Locator> {
    const box = await this.mark(quote).boundingBox()
    if (!box) throw new Error('the highlight is not on the screen')
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    if (this.isMobile) await this.page.touchscreen.tap(x, y)
    else await this.page.mouse.click(x, y)
    const card = this.page.getByRole('group', { name: /^Highlight/ })
    await expect(card).toBeVisible()
    return card
  }

  async openPanel(tab?: 'Bookmark' | 'Publik'): Promise<Locator> {
    await this.showControls()
    await this.page.getByRole('button', { name: 'Anotasi', exact: true }).click()
    if (tab) await this.page.getByRole('tab', { name: tab }).click()
    return this.page.getByRole('tabpanel')
  }

  /** Switches on what others made public, and puts the panel away. */
  async showPublic(): Promise<void> {
    const panel = await this.openPanel('Publik')
    const loaded = this.page.waitForResponse((r) => r.url().endsWith('/annotations/public') && r.ok())
    await panel.getByRole('switch', { name: 'Tampilkan anotasi publik' }).click()
    await loaded
    await this.page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
  }
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** In the browser: finds words in the text layer. */
function measure(
  sheet: Element,
  { first, last, select }: { first: number; last: number; select: boolean },
) {
  const walker = document.createTreeWalker(
    sheet.querySelector('.agam-text-layer')!,
    NodeFilter.SHOW_TEXT,
  )
  const words: { node: Node; start: number; end: number }[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const match of node.nodeValue!.matchAll(/\S+/g)) {
      words.push({ node, start: match.index, end: match.index + match[0].length })
    }
  }
  const [from, to] = [words[first], words[last]]
  const range = document.createRange()
  range.setStart(from.node, from.start)
  range.setEnd(to.node, to.end)
  if (select) getSelection()!.setBaseAndExtent(from.node, from.start, to.node, to.end)
  const { x, y, width, height } = range.getBoundingClientRect()
  return { x, y, width, height }
}
