import { describe, expect, it } from 'vitest'
import { loginPath, returnPath } from './session'

describe('login redirect paths', () => {
  it('round-trips the original page', () => {
    const path = loginPath({ pathname: '/books/1', search: '?q=a&b=c d', hash: '#x' })
    expect(returnPath(new URL(path, 'http://x').search)).toBe('/books/1?q=a&b=c%20d#x')
    expect(loginPath({ pathname: '/' })).toBe('/login')
  })

  it.each([
    '',
    '?next=https://evil.example',
    '?next=//evil.example',
    '?next=/%5Cevil.example',
    '?next=/%09/evil.example',
    '?next=/.//evil.example',
    '?next=javascript:alert(1)',
    '?next=/login',
  ])('falls back to the catalog for %s', (search) => {
    expect(returnPath(search)).toBe('/')
  })
})
