import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  PREFERENCES_KEY,
  savePreferences,
} from './preferences'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('reader preferences', () => {
  it('round-trips', () => {
    savePreferences({ zoom: 1.5, theme: 'sepia' })
    expect(loadPreferences()).toEqual({ zoom: 1.5, theme: 'sepia' })
  })

  it.each(['{broken', 'null', '[]', '"x"', '{"zoom":-1,"theme":"neon"}', '{"zoom":1e9}', '{"zoom":null}'])(
    'falls back to the defaults for %s',
    (stored) => {
      localStorage.setItem(PREFERENCES_KEY, stored)
      expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES)
    },
  )

  it('follows the app unless a theme was chosen', () => {
    expect(loadPreferences().theme).toBe('auto')
    localStorage.setItem(PREFERENCES_KEY, '{"zoom":1,"theme":"light"}')
    expect(loadPreferences().theme).toBe('light')
  })

  it('keeps the valid fields next to a broken one', () => {
    localStorage.setItem(PREFERENCES_KEY, '{"zoom":"huge","theme":"dark"}')
    expect(loadPreferences()).toEqual({ zoom: DEFAULT_PREFERENCES.zoom, theme: 'dark' })
  })

  it('survives blocked storage', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES)
    expect(() => savePreferences(DEFAULT_PREFERENCES)).not.toThrow()
  })
})
