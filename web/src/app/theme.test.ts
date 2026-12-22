import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const initScript = readFileSync(resolve('public/theme-init.js'), 'utf8')
const root = document.documentElement

function setSystem(dark: boolean) {
  const media = Object.assign(new EventTarget(), { matches: dark })
  vi.stubGlobal('matchMedia', () => media)
  return (next: boolean) => {
    media.matches = next
    media.dispatchEvent(new Event('change'))
  }
}

function snapshot() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!
  return [root.dataset.theme, root.style.colorScheme, meta.content]
}

function reset() {
  delete root.dataset.theme
  root.style.colorScheme = ''
  document.head.innerHTML = '<meta name="theme-color" content="">'
}

beforeEach(() => {
  localStorage.clear()
  reset()
  vi.resetModules()
})

describe('theme', () => {
  it.each([
    [null, false, 'light'],
    [null, true, 'dark'],
    ['system', true, 'dark'],
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['rusak', true, 'dark'],
  ])(
    'stored %s, system dark=%s → %s, before and after the app starts',
    async (stored, dark, expected) => {
      setSystem(dark)
      if (stored) localStorage.setItem('agam.theme', stored)

      new Function(initScript)()
      const beforeApp = snapshot()
      expect(beforeApp[0]).toBe(expected)

      reset()
      const { watchTheme } = await import('./theme')
      watchTheme()()
      expect(snapshot()).toEqual(beforeApp)
    },
  )

  it('persists the choice and follows the system only in system mode', async () => {
    const changeSystem = setSystem(false)
    const { setThemePreference, watchTheme } = await import('./theme')
    const stop = watchTheme()
    changeSystem(true)
    expect(root.dataset.theme).toBe('dark')

    setThemePreference('light')
    expect(localStorage.getItem('agam.theme')).toBe('light')
    changeSystem(false)
    changeSystem(true)
    expect(root.dataset.theme).toBe('light')
    stop()
  })

  it('follows a change made in another tab', async () => {
    setSystem(false)
    const { watchTheme } = await import('./theme')
    const stop = watchTheme()
    localStorage.setItem('agam.theme', 'dark')
    window.dispatchEvent(new StorageEvent('storage', { key: 'agam.theme' }))
    expect(root.dataset.theme).toBe('dark')
    stop()
  })
})
