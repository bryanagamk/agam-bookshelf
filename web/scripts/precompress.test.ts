// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { precompressDir } from './precompress'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'precompress-'))
  mkdirSync(join(dir, 'assets'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const text = 'const halaman = 1;\n'.repeat(100)

describe('precompressDir', () => {
  it('menulis salinan gzip dan brotli yang isinya sama, juga di subfolder', () => {
    writeFileSync(join(dir, 'index.html'), text)
    writeFileSync(join(dir, 'assets/app-1a.js'), text)

    const total = precompressDir(dir)

    expect(total.files).toBe(2)
    for (const file of ['index.html', 'assets/app-1a.js']) {
      expect(gunzipSync(readFileSync(join(dir, `${file}.gz`))).toString()).toBe(text)
      expect(brotliDecompressSync(readFileSync(join(dir, `${file}.br`))).toString()).toBe(text)
      expect(readFileSync(join(dir, file), 'utf8')).toBe(text)
    }
  })

  it('melewati jenis lain dan berkas yang tidak mengecil', () => {
    writeFileSync(join(dir, 'huruf.woff2'), text)
    writeFileSync(join(dir, 'contoh.pdf'), text)
    writeFileSync(join(dir, 'acak.wasm'), randomBytes(2000))
    writeFileSync(join(dir, 'kecil.js'), '1')

    precompressDir(dir)

    expect(readdirSync(dir).sort()).toEqual([
      'acak.wasm',
      'assets',
      'contoh.pdf',
      'huruf.woff2',
      'kecil.js',
    ])
  })
})
