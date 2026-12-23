import { afterEach, beforeEach, expect, it } from 'vitest'
import { trackTextSelection } from './textSelection'

let stop: () => void
let text: Text
beforeEach(() => {
  document.body.innerHTML =
    '<div id="root"><div data-page-number="1"><div class="agam-text-layer"><span>satu dua tiga empat</span></div></div></div>'
  text = document.querySelector('span')!.firstChild as Text
  stop = trackTextSelection(document.getElementById('root')!, () => {})
})
afterEach(() => stop())

const selection = () => document.getSelection()!
const caret = (offset: number) => {
  selection().collapse(text, offset)
  document.dispatchEvent(new Event('selectionchange'))
}
const mouse = (type: string, init: MouseEventInit = {}) =>
  text.parentElement!.dispatchEvent(new MouseEvent(type, { bubbles: true, detail: 1, ...init }))

it('puts the start of a drag back when the browser starts over at the pointer', () => {
  mouse('mousedown')
  caret(5)
  mouse('mousemove')
  caret(9)
  expect([selection().anchorOffset, selection().focusOffset]).toEqual([5, 9])
  mouse('mousemove')
  caret(13)
  expect(selection().toString()).toBe('dua tiga')
  caret(5) // back where it started: empty, on purpose
  expect(selection().isCollapsed).toBe(true)
})

it('leaves clicks and double-click drags alone', async () => {
  mouse('mousedown')
  caret(5)
  mouse('mouseup')
  await new Promise((resolve) => setTimeout(resolve))
  mouse('mousemove')
  caret(9)
  expect(selection().isCollapsed).toBe(true)

  mouse('mousedown', { detail: 2 })
  caret(5)
  mouse('mousemove', { detail: 2 })
  caret(9)
  expect(selection().isCollapsed).toBe(true)
})
