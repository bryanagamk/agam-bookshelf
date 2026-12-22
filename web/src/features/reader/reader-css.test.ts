// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('./reader.css', import.meta.url), 'utf8')

// jsdom has no layout. On a tablet, half of what the page controls leave is less than the buttons
// on the right need, so that column may never be narrower than its content.
it('never lets the right half of the bar shrink below its buttons', () => {
  const columns = /\.agam-bar \{[^}]*grid-template-columns:([^;]+);/.exec(css)?.[1].trim()
  expect(columns).toBe('minmax(0, 1fr) auto minmax(max-content, 1fr)')
})
