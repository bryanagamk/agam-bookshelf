import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { trackGestures, type GestureHandlers } from './gestures'

const handlers = {
  onSwipe: vi.fn(),
  onTap: vi.fn(),
  onDoubleTap: vi.fn(),
  onPinchStart: vi.fn(),
  onPinch: vi.fn(),
  onPinchEnd: vi.fn(),
  onWheelZoom: vi.fn(),
  canPanSideways: vi.fn(() => false),
} satisfies GestureHandlers

let area: HTMLElement
let stop: () => void

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="area"><p>Teks</p><a href="#x">Tautan</a></div>'
  area = document.getElementById('area')!
  stop = trackGestures(area, handlers)
})
afterEach(() => {
  stop()
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
  vi.clearAllMocks()
  handlers.canPanSideways.mockReturnValue(false)
  vi.useRealTimers()
})

type Point = [x: number, y: number]
function touch(type: string, time: number, points: Point[], target: Element = area) {
  const list = points.map(([clientX, clientY]) => ({ clientX, clientY }))
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    timeStamp: { value: time },
    touches: { value: type === 'touchend' ? [] : list },
    changedTouches: { value: list },
  })
  target.dispatchEvent(event)
  return event
}
function tap(time: number, at: Point = [200, 300], target?: Element) {
  touch('touchstart', time, [at], target)
  return touch('touchend', time + 50, [at], target)
}
const select = () => document.getSelection()!.selectAllChildren(area.querySelector('p')!)

describe('trackGestures', () => {
  it('reports one tap after making sure that no second one follows', () => {
    tap(0)
    expect(handlers.onTap).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(handlers.onTap).toHaveBeenCalledExactlyOnceWith(200, 300)
  })

  it('reports a double tap instead of two taps', () => {
    tap(0)
    expect(tap(200, [205, 304]).defaultPrevented).toBe(true)
    vi.runAllTimers()
    expect(handlers.onDoubleTap).toHaveBeenCalledExactlyOnceWith(205, 304)
    expect(handlers.onTap).not.toHaveBeenCalled()
  })

  it('leaves links, long presses and text selection alone', () => {
    tap(0, [200, 300], area.querySelector('a')!)
    touch('touchstart', 1000, [[200, 300]])
    touch('touchend', 1700, [[200, 300]]) // long press
    select()
    tap(3000) // only dismisses the selection
    vi.runAllTimers()
    expect(handlers.onTap).not.toHaveBeenCalled()

    touch('touchstart', 5000, [[300, 300]])
    touch('touchend', 5200, [[100, 300]]) // moves a selection handle
    expect(handlers.onSwipe).not.toHaveBeenCalled()
  })

  it('turns pages on a flick, except when the page can be panned or at the screen edge', () => {
    const flick = (time: number, from: number) => {
      touch('touchstart', time, [[from, 300]])
      touch('touchend', time + 200, [[from + 150, 300]])
    }
    flick(0, 10)
    handlers.canPanSideways.mockReturnValue(true)
    flick(1000, 200)
    expect(handlers.onSwipe).not.toHaveBeenCalled()
    handlers.canPanSideways.mockReturnValue(false)
    flick(2000, 200)
    expect(handlers.onSwipe).toHaveBeenCalledExactlyOnceWith('previous-page')
  })

  it('pinches around the midpoint and keeps the browser from zooming', () => {
    const start = touch('touchstart', 0, [
      [100, 200],
      [200, 200],
    ])
    expect(start.defaultPrevented).toBe(true)
    expect(handlers.onPinchStart).toHaveBeenCalledWith(150, 200)
    touch('touchmove', 20, [
      [100, 220],
      [300, 220],
    ])
    expect(handlers.onPinch).toHaveBeenCalledWith(200, 220, 2)
    touch('touchend', 40, [[100, 220]])
    vi.runAllTimers()
    expect(handlers.onPinchEnd).toHaveBeenCalledOnce()
    expect(handlers.onTap).not.toHaveBeenCalled()
  })

  it('zooms on ctrl + wheel only', () => {
    area.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }))
    expect(handlers.onWheelZoom).not.toHaveBeenCalled()
    const event = new WheelEvent('wheel', {
      deltaY: -10,
      ctrlKey: true,
      cancelable: true,
    })
    area.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(handlers.onWheelZoom.mock.lastCall![2]).toBeGreaterThan(1)
  })
})
