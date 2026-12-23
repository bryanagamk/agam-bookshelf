// Highlight engine (AB-032): exact rects, mouse drags that are never lost, keyboard focus.
//   node highlight.mjs [http://127.0.0.1:5173]     needs the Vite dev server
import { check, openHighlightDemo, run, sleep } from './lib.mjs'
import { errorOf, samplePdf } from './sample-pdf.mjs'

const base = process.argv[2] ?? 'http://127.0.0.1:5173'
const PAGES = [
  { leading: 11 }, // as tight as the letters are high
  { leading: 11.6 },
  { leading: 12.6 },
  { leading: 15 },
  { leading: 15, rotate: 90 },
  { leading: 15, rotate: 180 },
  { leading: 15, rotate: 270 },
]
const SCREENS = [
  { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 },
  { viewport: { width: 834, height: 900 }, deviceScaleFactor: 2 },
  { viewport: { width: 412, height: 900 }, deviceScaleFactor: 2.625 },
]
/** In em. Further off and a rect visibly cuts a letter or covers the next word. */
const TOLERANCE = 0.3
const sample = samplePdf(PAGES)

async function wordRects(browser) {
  for (const screen of SCREENS) {
    const { context, page, go } = await openHighlightDemo(browser, base, sample.pdf, 1, screen)
    for (const [index, { leading, rotate = 0 }] of PAGES.entries()) {
      await go(index + 1)
      const found = await page.evaluate(
        (number) =>
          wordsOn(number).map((word) => ({
            text: word.text,
            rects: draftsOf(rangeOf(word)).flatMap(({ rects }) => rects),
          })),
        index + 1,
      )
      const words = sample.words[index]
      const same =
        found.length === words.length &&
        found.every(({ text, rects }, i) => text === words[i].text && rects.length === 1)
      const errors = same ? found.map(({ rects }, i) => errorOf(rects[0], words[i], rotate)) : []
      const off = errors.filter((error) => error > TOLERANCE).length
      const share = off / words.length
      check(
        `rects ${screen.viewport.width}px@${screen.deviceScaleFactor}, leading ${leading}, ${rotate}°`,
        same && share <= (leading < 13 ? 0.01 : 0),
        `${off} of ${words.length} words off, at most ${Math.max(0, ...errors).toFixed(2)} em`,
      )
    }
    await context.close()
  }
}

async function drags(browser) {
  const { context, page } = await openHighlightDemo(browser, base, sample.pdf, 4, {
    deviceScaleFactor: 1.25,
  })
  // From many places inside a letter: Chromium loses the start of some of these by itself.
  const drags = await page.evaluate(() => {
    const words = wordsOn(4)
    const result = []
    for (let i = 0; i + 25 < words.length && result.length < 80; i += 3) {
      const [a, b] = [rangeOf(words[i]), rangeOf(words[i + 25])].map((r) => r.getBoundingClientRect())
      if (b.bottom > innerHeight - 90) break
      const start = [a.left + a.width * (0.3 + 0.05 * (i % 7)), a.top + a.height / 2]
      result.push([start, [b.left + b.width / 2 + 0.37, b.top + b.height / 2]])
    }
    return result
  })
  let lost = 0
  for (const [from, to] of drags.flatMap(([a, b]) => [[a, b], [b, a]])) {
    await page.mouse.move(...from)
    await page.mouse.down()
    await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 3 })
    await page.mouse.move(...to, { steps: 3 })
    await page.mouse.up()
    await sleep(8)
    const count = await page.evaluate(() => {
      const count = selectedDrafts()[0]?.quote.split(' ').length ?? 0
      getSelection().removeAllRanges()
      return count
    })
    if (count < 25) lost++
  }
  check('mouse drags select everything', drags.length > 20 && lost === 0, `${lost} of ${drags.length * 2} lost`)
  await context.close()
}

async function focus(browser) {
  const { context, page } = await openHighlightDemo(browser, base, sample.pdf, 1, {
    viewport: { width: 1000, height: 500 },
  })
  const highlight = async (first, last) => {
    await page.evaluate(
      ([first, last]) => {
        const words = wordsOn(1)
        document.querySelector('.agam-scroller').focus()
        getSelection().removeAllRanges()
        getSelection().addRange(rangeOf(words[first], words[last]))
      },
      [first, last],
    )
    await page.getByRole('button', { name: 'Tandai' }).click()
    await sleep(200)
  }
  await highlight(500, 535) // three lines, below the screen
  await highlight(20, 22)
  await page.evaluate(() => {
    const scroller = document.querySelector('.agam-scroller')
    scroller.scrollTop = 0
    scroller.focus()
  })
  const tops = []
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Tab')
    await sleep(300)
    const state = await page.evaluate(() => {
      const lines = [...document.activeElement.querySelectorAll('[data-outline]')]
      const boxes = lines.map((line) => line.getBoundingClientRect())
      return {
        lines: lines.length,
        outlined: lines.every((line) => getComputedStyle(line).outlineStyle === 'solid'),
        visible: boxes.every((box) => box.top >= 0 && box.bottom <= innerHeight),
        top: document.querySelector('.agam-scroller').scrollTop + (boxes[0]?.top ?? 0),
      }
    })
    tops.push(state.top)
    check(`focus on highlight ${i + 1}`, state.lines > 0 && state.outlined && state.visible, state)
  }
  check('Tab goes down the page', tops[0] < tops[1])
  await context.close()
}

await run(async (browser) => {
  await wordRects(browser)
  await drags(browser)
  await focus(browser)
})
