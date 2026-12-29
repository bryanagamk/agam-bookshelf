import { act, render } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'

const screenThere = () => document.getElementById('boot') !== null
const value = () => document.querySelector('progress')?.value
const settle = () => act(async () => {})

beforeEach(() => {
  vi.resetModules()
  document.body.innerHTML = '<div id="boot"><progress max="5" value="2"></progress></div>'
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
  render(<App />)
  await settle()
  return async (stage: string) => {
    act(() => next(stage))
    await settle()
  }
}

it('moves on with what is really done, and goes when the first page is there', async () => {
  const go = await open()
  expect(value()).toBe(3)
  await go('akun')
  expect(value()).toBe(4)
  await go('siap')
  expect(screenThere()).toBe(false)
})

it('goes at once when nothing has to be waited for, and does not come back', async () => {
  const go = await open()
  await go('siap')
  expect(screenThere()).toBe(false)
  await go('akun')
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
