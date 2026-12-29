import { act, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const screenThere = () => document.getElementById('boot') !== null
const value = () => document.querySelector('progress')?.value
const isInert = () => document.getElementById('root')!.inert
const settle = () => act(async () => {})

beforeEach(() => {
  vi.resetModules()
  document.body.innerHTML =
    '<div id="root"></div><div id="boot"><progress max="5" value="2"></progress></div>'
})

/** Halaman yang menunggu kodenya, lalu akunnya, lalu tampil. */
async function open() {
  const { BootHold, FirstPageLoading, useBootEnd } = await import('./boot')
  let next!: (stage: string) => void
  function App() {
    const [stage, setStage] = useState('kode')
    next = setStage
    useBootEnd()
    if (stage === 'kode') return <FirstPageLoading />
    return stage === 'akun' ? <BootHold step={5} /> : <h1>Beranda</h1>
  }
  render(<App />, { container: document.getElementById('root')! })
  await settle()
  return async (stage: string) => {
    act(() => next(stage))
    await settle()
  }
}

it('moves on with what is really done, and goes when the first page is there', async () => {
  const go = await open()
  expect(value()).toBe(3)
  expect(isInert()).toBe(true)
  await go('akun')
  expect(value()).toBe(4)
  expect(isInert()).toBe(true)
  await go('siap')
  expect(screenThere()).toBe(false)
  expect(isInert()).toBe(false)
})

it('goes at once when nothing has to be waited for, and does not come back', async () => {
  const go = await open()
  await go('siap')
  expect(screenThere()).toBe(false)
  await go('akun')
  expect(isInert()).toBe(false)
  await go('siap')
  expect(screenThere()).toBe(false)
})

it('knows that the styles of the app are missing', async () => {
  const { hasBootFailed } = await import('./boot')
  expect(hasBootFailed()).toBe(false)
  document.getElementById('boot')!.setAttribute('data-failed', '')
  expect(hasBootFailed()).toBe(true)
  document.body.innerHTML = ''
  expect(hasBootFailed()).toBe(false)
})

describe('the styles of the app', () => {
  const state = (value: DocumentReadyState) =>
    vi.spyOn(document, 'readyState', 'get').mockReturnValue(value)
  /** `sheet` seperti di browser: `null`, lalu berisi; di Firefox sempat menolak dibaca. */
  function addLink(sheet: () => unknown) {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    Object.defineProperty(link, 'sheet', { get: sheet })
    document.body.append(link)
  }
  async function wait(start: () => void) {
    const { whenStyled } = await import('./boot')
    vi.useFakeTimers()
    whenStyled(start)
  }
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('are waited for, without an event that could be missed', async () => {
    state('interactive')
    let sheet: unknown = null
    addLink(() => sheet)
    const start = vi.fn()
    await wait(start)
    vi.advanceTimersByTime(5000)
    sheet = {
      get cssRules() {
        throw new DOMException('loading', 'InvalidAccessError')
      },
    }
    vi.advanceTimersByTime(5000)
    expect(start).not.toHaveBeenCalled()
    sheet = { cssRules: [{}] }
    vi.advanceTimersByTime(5000)
    expect(start).toHaveBeenCalledOnce()
  })

  it.each(['there', 'not in the page', 'given up by the browser', 'reported as failed'])(
    'do not hold the app when they are %s',
    async (how) => {
      state(how === 'given up by the browser' ? 'complete' : 'interactive')
      if (how !== 'not in the page') addLink(() => (how === 'there' ? { cssRules: [{}] } : null))
      if (how === 'reported as failed')
        document.getElementById('boot')!.setAttribute('data-failed', '')
      const start = vi.fn()
      await wait(start)
      expect(start).toHaveBeenCalledOnce()
    },
  )
})
