import { afterEach, describe, expect, it } from 'vitest'
import { keyToAction, swipeAction } from './input'

afterEach(() => document.body.replaceChildren())

function setup() {
  document.body.innerHTML =
    '<main><div id="reader"><button id="in"></button><input id="page"></div></main>' +
    '<button id="out"></button><div id="edit" contenteditable="true"><b id="bold"></b></div>'
  const root = document.getElementById('reader')!
  return (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return keyToAction(event, root)
  }
}
const byId = (id: string) => document.getElementById(id)!

describe('keyToAction', () => {
  it('handles keys pressed in the reader or on something around it', () => {
    const press = setup()
    for (const target of [byId('in'), document.querySelector('main')!, document.body]) {
      expect(press(target, { key: 'ArrowRight' })).toBe('next-page')
    }
    expect(press(document.body, { key: '+', shiftKey: true })).toBe('zoom-in')
    expect(press(document.body, { key: 'f' })).toBe('toggle-focus')
  })

  it('leaves typing, other widgets and shortcuts alone', () => {
    const press = setup()
    for (const id of ['page', 'out', 'edit', 'bold']) {
      expect(press(byId(id), { key: 'ArrowRight' })).toBeNull()
      expect(press(byId(id), { key: '0' })).toBeNull()
    }
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(press(document.body, { key: 'ArrowRight', ...modifier })).toBeNull()
    }
    expect(press(document.body, { key: 'ArrowRight', shiftKey: true })).toBeNull()
    expect(press(document.body, { key: 'PageDown' })).toBeNull()
  })

  it('respects keys that a widget already handled', () => {
    const press = setup()
    byId('in').addEventListener('keydown', (event) => event.preventDefault())
    expect(press(byId('in'), { key: 'ArrowRight' })).toBeNull()
  })
})

describe('swipeAction', () => {
  const start = { x: 200, y: 300, time: 0 }
  it('turns the page on a quick horizontal flick only', () => {
    expect(swipeAction(start, { x: 90, y: 310, time: 200 })).toBe('next-page')
    expect(swipeAction(start, { x: 310, y: 290, time: 200 })).toBe('previous-page')
    expect(swipeAction(start, { x: 170, y: 300, time: 200 })).toBeNull()
    expect(swipeAction(start, { x: 100, y: 200, time: 200 })).toBeNull()
    expect(swipeAction(start, { x: 90, y: 300, time: 900 })).toBeNull()
  })
})
