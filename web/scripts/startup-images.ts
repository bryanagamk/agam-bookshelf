// Layar awal aplikasi yang dipasang di iPhone dan iPad. Android membuatnya sendiri dari manifest;
// iOS hanya menampilkan gambar yang ukurannya persis sama dengan layarnya, dan tanpa itu layarnya
// kosong. Membuat ulang gambarnya (dari folder web/): node scripts/startup-images.ts
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import type { HtmlTagDescriptor } from 'vite'

/** Lebar dan tinggi layar (tegak) dalam CSS px, lalu kerapatannya. */
const IPHONES = [
  [375, 667, 2], // SE 2 dan 3, 8
  [414, 736, 3], // 8 Plus
  [375, 812, 3], // X, XS, 11 Pro, 12 mini, 13 mini
  [414, 896, 2], // XR, 11
  [414, 896, 3], // XS Max, 11 Pro Max
  [390, 844, 3], // 12, 13, 14, 16e
  [428, 926, 3], // 12 dan 13 Pro Max, 14 Plus
  [393, 852, 3], // 14 Pro, 15, 16
  [430, 932, 3], // 14 dan 15 Pro Max, 15 dan 16 Plus
  [402, 874, 3], // 16 Pro, 17
  [420, 912, 3], // Air
  [440, 956, 3], // 16 dan 17 Pro Max
]
const IPADS = [
  [744, 1133, 2], // mini 6 dan 7
  [768, 1024, 2], // mini 5, 9,7 inci
  [810, 1080, 2], // 10,2 inci
  [820, 1180, 2], // Air 10,9 dan 11 inci, iPad 10 dan 11
  [834, 1112, 2], // Air 3, Pro 10,5 inci
  [834, 1194, 2], // Pro 11 inci
  [834, 1210, 2], // Pro 11 inci M4
  [1024, 1366, 2], // Pro 12,9 inci, Air 13 inci
  [1032, 1376, 2], // Pro 13 inci M4
]
/** Latar `--background` tiap tema, seperti `theme-color`. */
const THEMES = { light: '#fdfefd', dark: '#181d1b' }

export interface StartupImage {
  /** Di dalam public/. */
  file: string
  width: number
  height: number
  ratio: number
  background: string
  media: string
}

export const startupImages: StartupImage[] = [...IPHONES, ...IPADS].flatMap((device) => {
  const [short, long, ratio] = device
  const orientations = IPADS.includes(device) ? ['portrait', 'landscape'] : ['portrait']
  return orientations.flatMap((orientation) =>
    Object.entries(THEMES).map(([theme, background]) => {
      const [width, height] = (orientation === 'portrait' ? [short, long] : [long, short]).map(
        (side) => side * ratio,
      )
      return {
        file: `startup/${width}x${height}-${theme}.png`,
        width,
        height,
        ratio,
        background,
        // iOS selalu menyebut ukuran layarnya dalam posisi tegak.
        media: `(device-width:${short}px) and (device-height:${long}px) and (-webkit-device-pixel-ratio:${ratio}) and (orientation:${orientation}) and (prefers-color-scheme:${theme})`,
      }
    }),
  )
})

export const startupLinks = (): HtmlTagDescriptor[] =>
  startupImages.map(({ file, media }) => ({
    tag: 'link',
    attrs: { rel: 'apple-touch-startup-image', media, href: `/${file}` },
    injectTo: 'head',
  }))

/** Lambang di public/favicon.svg dan index.html, dalam kotak 32 × 32. */
const LOGO_PX = 72
const BOOKS = [
  { x: 5, y: 4, width: 6, height: 24, degrees: 0, color: '#10614d' },
  { x: 13, y: 7, width: 6, height: 21, degrees: 0, color: '#379a7f' },
  { x: 21, y: 5, width: 6, height: 23, degrees: 8, color: '#81d8bb' }, // diputar pada (24, 16)
]
const CORNER = 1
const SAMPLES = 4

function isInside(book: (typeof BOOKS)[number], px: number, py: number): boolean {
  const angle = (-book.degrees * Math.PI) / 180
  const [dx, dy] = [px - 24, py - 16]
  const x = 24 + dx * Math.cos(angle) - dy * Math.sin(angle)
  const y = 16 + dx * Math.sin(angle) + dy * Math.cos(angle)
  // Jarak ke persegi yang lebih kecil sebesar sudutnya.
  const outX = Math.max(book.x + CORNER - x, 0, x - (book.x + book.width - CORNER))
  const outY = Math.max(book.y + CORNER - y, 0, y - (book.y + book.height - CORNER))
  return Math.hypot(outX, outY) <= CORNER
}

const rgb = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data])
  const result = Buffer.alloc(body.length + 8)
  result.writeUInt32BE(data.length)
  body.copy(result, 4)
  result.writeUInt32BE(crc32(body), body.length + 4)
  return result
}

/** PNG dengan palet: latar, lalu tiap warna buku dengan 16 tingkat kepekatan untuk tepi yang halus. */
export function drawStartupImage({ width, height, ratio, background }: StartupImage): Buffer {
  const levels = SAMPLES * SAMPLES
  const from = rgb(background)
  const palette = [from]
  for (const { color } of BOOKS)
    for (let level = 1; level <= levels; level++)
      palette.push(rgb(color).map((to, i) => Math.round(from[i] + ((to - from[i]) * level) / levels)))

  const row = width + 1 // byte pertama tiap baris: tanpa filter
  const pixels = Buffer.alloc(row * height)
  const size = LOGO_PX * ratio
  const [left, top] = [(width - size) / 2, (height - size) / 2]
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      for (const [index, book] of BOOKS.entries()) {
        let level = 0
        for (let sample = 0; sample < levels; sample++) {
          const px = x + ((sample % SAMPLES) + 0.5) / SAMPLES
          const py = y + (Math.floor(sample / SAMPLES) + 0.5) / SAMPLES
          if (isInside(book, (px / size) * 32, (py / size) * 32)) level++
        }
        if (level > 0)
          pixels[(Math.floor(top) + y) * row + 1 + Math.floor(left) + x] = index * levels + level
      }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 3], 8) // 8 bit per piksel, berpalet
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(palette.flat())),
    chunk('IDAT', deflateSync(pixels, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

if (import.meta.main) {
  rmSync('public/startup', { recursive: true, force: true })
  mkdirSync('public/startup')
  let bytes = 0
  for (const image of startupImages) {
    const png = drawStartupImage(image)
    writeFileSync(`public/${image.file}`, png)
    bytes += png.length
  }
  console.log(`${startupImages.length} gambar, ${(bytes / 1000).toFixed(0)} KB`)
}
