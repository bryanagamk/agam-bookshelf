// Helpers for the reader checks. Playwright is not a dependency of this repo yet (AB-038), so it
// comes from NODE_PATH; see README.md.
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let failures = 0
export function check(name, passed, detail = '') {
  if (!passed) failures++
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail)
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${text && ` · ${text}`}`)
}

/** Runs the checks in a browser; the exit code says whether all of them passed. */
export async function run(checks) {
  const browser = await chromium.launch()
  try {
    await checks(browser)
  } finally {
    await browser.close()
  }
  console.log(failures ? `${failures} failed` : 'all passed')
  process.exitCode = failures ? 1 : 0
}

export const pageReady = (page, number) =>
  page.waitForSelector(
    `[data-page-number="${number}"][data-text-layer-status="ready"][aria-busy="false"]`,
    { timeout: 60_000 },
  )

/** Opens `pdf` in the dev page of the highlight engine. */
export async function openHighlightDemo(browser, base, pdf, number, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, ...options })
  const page = await context.newPage()
  page.on('pageerror', (error) => check('no page error', false, error.message))
  await page.route('**/sample-under-test.pdf', (route) =>
    route.fulfill({ body: pdf, contentType: 'application/pdf' }),
  )
  // The reader waits for the user, and there is no API behind the dev server here.
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: {
        id: 1,
        email: 'uji@example.com',
        display_name: 'Uji',
        role: 'reader',
        password_change_suggested: false,
        created_at: '2026-01-01T00:00:00Z',
      },
    }),
  )
  const go = async (to) => {
    await page.goto(`${base}/dev/highlight?src=/sample-under-test.pdf&page=${to}`)
    await pageReady(page, to)
    await sleep(300)
    await page.evaluate(installHelpers)
  }
  await go(number)
  return { context, page, go }
}

/** In the browser: finds words in the text layer and what the engine makes of a range. */
async function installHelpers() {
  const { readSelection } = await import('/src/features/annotations/engine/selection.ts')
  window.wordsOn = (number) => {
    const layer = document.querySelector(`[data-page-number="${number}"] .agam-text-layer`)
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    const words = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.data.matchAll(/\S+/g)) {
        words.push({ node, start: match.index, end: match.index + match[0].length, text: match[0] })
      }
    }
    return words
  }
  window.rangeOf = (first, last = first) => {
    const range = document.createRange()
    range.setStart(first.node, first.start)
    range.setEnd(last.node, last.end)
    return range
  }
  window.draftsOf = (range) => readSelection(range, document.body)?.drafts ?? []
  window.selectedDrafts = () => {
    const selection = getSelection()
    return selection.rangeCount ? window.draftsOf(selection.getRangeAt(0)) : []
  }
}
