// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { writeServiceWorker } from './service-worker'

const PAGE = '<head><script src="/theme-init.js"></script><script src="/boot.js"></script><title>x</title></head>'

function build(changes: Record<string, string> = {}, source = 'self') {
  const dir = mkdtempSync(join(tmpdir(), 'agam-sw-'))
  onTestFinished(() => rmSync(dir, { recursive: true }))
  mkdirSync(join(dir, 'assets'))
  const files = {
    'index.html': PAGE,
    'theme-init.js': 'tema',
    'boot.js': 'pembuka',
    'favicon.svg': '<svg/>',
    'manifest.webmanifest': '{}',
    'THIRD_PARTY_NOTICES.txt': 'lisensi',
    'assets/app-1a.js': 'app',
    ...changes,
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  const result = writeServiceWorker(dir, source)
  return { ...result, read: (name: string) => readFileSync(join(dir, name), 'utf8') }
}

it('lists the files of the app and marks the page with the same version', () => {
  const { version, files, read } = build()
  expect(files).toEqual([
    '/assets/app-1a.js',
    expect.stringMatching(/^\/theme-init\.js\?v=\w{16}$/),
    expect.stringMatching(/^\/boot\.js\?v=\w{16}$/),
    '/favicon.svg',
  ])
  expect(read('sw.js')).toContain(`const VERSION = "${version}"\nconst FILES = ["/assets/app-1a.js"`)
  expect(read('index.html')).toContain(`<meta name="agam-build" content="${version}" />`)
  expect(read('index.html')).toContain(`<script src="${files[1]}">`)
  expect(read('index.html')).toContain(`<script src="${files[2]}">`)
})

it('gives the same version to the same build, and another one to every change', () => {
  const { version } = build()
  expect(build().version).toBe(version)
  // Tidak disimpan service worker.
  expect(build({ 'THIRD_PARTY_NOTICES.txt': 'lain' }).version).toBe(version)
  const others = [
    build({ 'assets/more-2b.js': 'lagi' }),
    build({ 'index.html': PAGE.replace('x', 'y') }),
    build({ 'theme-init.js': 'tema baru' }),
    build({ 'boot.js': 'pembuka baru' }),
    build({ 'favicon.svg': '<svg></svg>' }),
    build({}, 'self // baru'),
  ].map((result) => result.version)
  expect(new Set([version, ...others]).size).toBe(7)
})

it('fails when the page no longer loads one of these scripts', () => {
  expect(() => build({ 'index.html': '<title>x</title>' })).toThrow('theme-init.js')
  expect(() => build({ 'index.html': '<script src="/theme-init.js">' })).toThrow('boot.js')
})
