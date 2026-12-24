// Proves that the checks behind every test (support/guard.ts) see what they are there for:
// otherwise they could be blind without anybody noticing.
import { expect, test } from '../support/test.ts'

const SCRIPT = "new Worker('/worker.js'); setTimeout(() => { throw new Error('nobody catches this') })"

test('violations, errors and failing answers are noticed', async ({ page, problems, baseURL }) => {
  await page.route(`${baseURL}/guard/**`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'Content-Security-Policy': "default-src 'none'; script-src 'nonce-e2e'; connect-src *" },
      body: `<script>'inline, blocked while the page loads'</script><script nonce="e2e">${SCRIPT}
        console.error('said by the page'); fetch('/broken')</script>`,
    }),
  )
  await page.route(`${baseURL}/broken`, (route) => route.fulfill({ status: 502 }))
  await page.goto('/guard/page')
  for (const expected of [
    /CSP violation .*script-src-elem blocked inline/,
    /CSP violation .*worker-src blocked/,
    /uncaught error .*nobody catches this/,
    /console error .*said by the page/,
    /502 for GET .*\/broken/,
  ]) {
    await expect.poll(() => problems.join('\n')).toMatch(expected)
  }
  problems.length = 0
})
