import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Markdown } from './Markdown'
import { plainText, safeHref } from './parse'

const html = (source: string) => render(<Markdown source={source} />).container.firstElementChild!
const inner = (source: string) =>
  html(source).innerHTML.replace(/ (class|title|rel|target)="[^"]*"/g, '')

describe('Markdown', () => {
  it.each([
    ['**tebal** dan *miring*', '<p><strong>tebal</strong> dan <em>miring</em></p>'],
    ['__tebal__ dan _miring_', '<p><strong>tebal</strong> dan <em>miring</em></p>'],
    ['***dua***', '<p><strong><em>dua</em></strong></p>'],
    ['**a *b* c**', '<p><strong>a <em>b</em> c</strong></p>'],
    ['satu\ndua\n\ntiga', '<p>satu<br>dua</p><p>tiga</p>'],
    ['- a\n- **b**\n\n- c', '<ul><li>a</li><li><strong>b</strong></li><li>c</li></ul>'],
    ['3. a\n4. b', '<ol start="3"><li>a</li><li>b</li></ol>'],
    ['Daftar:\n* a\nlanjutan\n\nakhir', '<p>Daftar:</p><ul><li>a<br>lanjutan</li></ul><p>akhir</p>'],
    ['[situs](https://a.id/x)', '<p><a href="https://a.id/x">situs</a></p>'],
    ['[*a*](<https://a.id/> "judul")', '<p><a href="https://a.id/"><em>a</em></a></p>'],
    ['<https://a.id/>', '<p><a href="https://a.id/">https://a.id/</a></p>'],
    [
      'Lihat (https://id.wikipedia.org/wiki/A_(b)).',
      '<p>Lihat (<a href="https://id.wikipedia.org/wiki/A_(b)">https://id.wikipedia.org/wiki/A_(b)</a>).</p>',
    ],
    ['[surat](mailto:a@b.id)', '<p><a href="mailto:a@b.id">surat</a></p>'],
  ])('renders %j', (source, expected) => expect(inner(source)).toBe(expected))

  it.each([
    ['2 * 3 * 4', '2 * 3 * 4'],
    ['nama_berkas_panjang', 'nama_berkas_panjang'],
    ['**belum selesai', '**belum selesai'],
    ['*a **b* c', 'a **b c'],
    ['\\*bukan miring\\*', '*bukan miring*'],
    ['# judul', '# judul'],
    ['List<String> a < b && c', 'List<String> a < b && c'],
    ['****', '****'],
    ['[a]', '[a]'],
  ])('leaves other text alone: %j', (source, text) => expect(html(source).textContent).toBe(text))
})

describe('safety', () => {
  const ATTACKS = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">x</a>',
    '<svg/onload=alert(1)>',
    '<javascript:alert(1)>',
    '[a]: javascript:alert(1)\n\n[a] [x][a]',
    '[x](javascript:alert(1))',
    '[x](JaVaScRiPt:alert(1))',
    '[x](<javascript:alert(1)>)',
    '[x]( javascript:alert(1))',
    '[x](java\tscript:alert(1))',
    '[x](\u0001javascript:alert(1))',
    '[x](javascript&colon;alert(1))',
    '[x](data:text/html,<script>alert(1)</script>)',
    '[x](vbscript:msgbox(1))',
    '[x](file:///etc/passwd)',
    '[x](blob:https://a.id/1)',
    '[x](//a.id)',
    '[x](/api/auth/logout)',
    '[x](#a)',
    '![x](javascript:alert(1))',
    '![x](https://a.id/lacak.png)',
    '[https://a.id](javascript:alert(1))',
    '[x](https://a.id" onmouseover="alert(1))',
  ]
  const TAGS = new Set(['DIV', 'P', 'BR', 'STRONG', 'EM', 'UL', 'OL', 'LI', 'A'])

  it.each(ATTACKS)('makes nothing but text and safe links of %j', (source) => {
    const root = html(source)
    for (const element of [root, ...root.querySelectorAll('*')]) {
      expect(TAGS).toContain(element.tagName)
      const allowed = ['class', 'href', 'title', 'rel', 'target', 'start']
      expect(allowed).toEqual(expect.arrayContaining(element.getAttributeNames()))
    }
    for (const link of root.querySelectorAll('a')) {
      expect(link.protocol).toMatch(/^(https?|mailto):$/)
      expect(link.host).toBe('a.id')
      expect(link.rel).toContain('noopener')
      expect(link.title).toBe(link.getAttribute('href'))
    }
  })

  it('allows only complete addresses', () => {
    expect(safeHref('https://a.id')).toBe('https://a.id/')
    expect(safeHref('HTTPS://a.id')).toBe('https://a.id/')
    for (const bad of ['https:a', 'http://', 'javascript:1', '', 'a.id']) {
      expect(safeHref(bad)).toBeNull()
    }
  })

  it('stays fast for the longest note, whatever it is made of', () => {
    const bits = ['*', '_', '**a ', '*a _b __c ', '[', '[a](', '[a](b(', '<', '(', '\\', '- ', 'http://']
    const start = performance.now()
    for (const bit of bits) plainText(bit.repeat(10_000 / bit.length))
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

it('gives the text without formatting for lists', () => {
  expect(plainText('**a** [b](https://a.id)\nc\n\n- d\n- e')).toBe('a b c d · e')
})
