// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { moveAppFiles } from './boot-screen'
import { drawStartupImage, startupImages, startupLinks } from './startup-images'

const SCRIPT = '<script type="module" crossorigin src="/assets/index-1a.js"></script>'
const STYLES = '<link rel="stylesheet" crossorigin href="/assets/index-2b.css">'
const page = (files: string[]) =>
  `<head>\n    ${files.join('\n    ')}\n  </head>\n  <body>\n    <div id="boot"></div>\n  </body>`

it('puts the files of the app after the opening screen, the styles first', () => {
  expect(moveAppFiles(page([SCRIPT, STYLES]))).toBe(
    `<head>\n  </head>\n  <body>\n    <div id="boot"></div>\n    ${STYLES}\n    ${SCRIPT}\n  </body>`,
  )
})

it('fails when the build has other files than it knows', () => {
  expect(() => moveAppFiles(page([SCRIPT]))).toThrow('satu CSS')
  expect(() => moveAppFiles(page([SCRIPT, STYLES, STYLES]))).toThrow('satu CSS')
})

it('has a startup image of the exact size for every screen, light and dark, and no other', () => {
  for (const { file, width, height } of startupImages) {
    const png = readFileSync(`public/${file}`)
    expect([png.readUInt32BE(16), png.readUInt32BE(20)], file).toEqual([width, height])
  }
  expect(readdirSync('public/startup')).toHaveLength(startupImages.length)
  const media = startupLinks().map(({ attrs }) => attrs?.media)
  expect(new Set(media).size).toBe(media.length)
  expect(existsSync('public/startup/1170x2532-dark.png')).toBe(true)
})

it('draws the image that is in the repository', () => {
  const image = startupImages[0]
  // Panjangnya bisa berbeda antarversi zlib; palet dan ukurannya tidak.
  const head = (png: Buffer) => png.subarray(0, 200).toString('hex')
  expect(head(readFileSync(`public/${image.file}`))).toBe(head(drawStartupImage(image)))
})

it('shows the same colours and logo everywhere', () => {
  const html = readFileSync('index.html', 'utf8')
  const books = (svg: string) => svg.match(/<rect[^>]*?\/>/g)!.map((rect) => rect.replace(/\s*\/>/, ''))
  expect(books(html)).toEqual(books(readFileSync('public/favicon.svg', 'utf8')))
  for (const { background } of startupImages) expect(html).toContain(`background: ${background}`)
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8')) as Record<string, string>
  expect(manifest.background_color).toBe(startupImages[0].background)
})
