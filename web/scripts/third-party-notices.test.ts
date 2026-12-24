// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { cssPackages, librariesInside, packageDir, renderNotices } from './third-party-notices'

const installed = (path: string) => resolve(import.meta.dirname, '../node_modules', path)

/** `node_modules` tiruan. */
function install(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'agam-notices-'))
  onTestFinished(() => rmSync(root, { recursive: true }))
  for (const [name, text] of Object.entries(files)) {
    const file = join(root, 'node_modules', name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  return (path: string) => join(root, 'node_modules', path)
}

it('lists each package once, and the same licence once', () => {
  const at = install({
    'a/package.json': '{"name":"a","version":"1.0.0"}',
    'a/LICENSE': 'Izin bersama\r\n',
    '@b/c/package.json': '{"name":"@b/c","version":"2.0.0"}',
    '@b/c/LICENSE.md': 'Izin bersama',
  })
  const text = renderNotices([at('a/x.js'), at('a/lib/y.js'), at('@b/c/index.js')])
  expect(text).toContain('@b/c 2.0.0\na 1.0.0\n')
  expect(text.match(/Izin bersama/g)).toHaveLength(1)
  expect(text).toContain('shadcn/ui')
})

it('fails for a package without a licence text', () => {
  const at = install({ 'a/package.json': '{"name":"a","version":"1.0.0"}' })
  expect(() => renderNotices([at('a/x.js')])).toThrow(/Paket a /)
})

it('covers what is inside pdf.js and the data files it ships', () => {
  const text = renderNotices(
    [
      'legacy/build/pdf.mjs',
      'legacy/build/pdf.worker.min.mjs',
      'wasm/openjpeg.wasm',
      'cmaps/H.bcmap',
      'standard_fonts/FoxitFixed.pfb',
    ].map((file) => installed(`pdfjs-dist/${file}`)),
  )
  for (const part of [
    ...['core-js', 'Brotli', 'wasm/LICENSE_OPENJPEG', 'wasm/LICENSE_JBIG2', 'wasm/LICENSE_QCMS'],
    ...['cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION'],
  ])
    expect(text).toContain(part)
})

it('fails when pdf.js starts to contain something else', () => {
  const at = install({
    'pdfjs-dist/package.json': '{"name":"pdfjs-dist","version":"9.0.0"}',
    'pdfjs-dist/LICENSE': 'Apache',
    'pdfjs-dist/build/pdf.mjs': ';// ./external/baru/baru.js\n',
  })
  expect(() => renderNotices([at('pdfjs-dist/build/pdf.mjs')])).toThrow(/pustaka baru: baru/)
})

it('reads names from paths, CSS and the comments of webpack', () => {
  expect(packageDir('/w/node_modules/.pnpm/@a+b@1/node_modules/@a/b/dist/x.js')).toBe(
    '/w/node_modules/.pnpm/@a+b@1/node_modules/@a/b',
  )
  expect(cssPackages(`@import 'tailwindcss';\n@import "@a/b/x.css";\n@import './lokal.css';`)).toEqual([
    'tailwindcss',
    '@a/b',
  ])
  expect(
    librariesInside('// MODULE: ./node_modules/core-js/a.js\n;// ./external/qcms/q.js\n;// ./src/x.js'),
  ).toEqual(['core-js', 'qcms'])
})
