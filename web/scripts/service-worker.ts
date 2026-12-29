import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'
import { EXTENSIONS } from './precompress.ts'

const SOURCE = 'src/pwa/sw.js'
/** Di luar `assets/`, yang dibutuhkan setiap halaman. */
const SCRIPTS = ['theme-init.js', 'boot.js']
const LOGO = 'favicon.svg'

const sha = (...parts: (string | Buffer)[]) => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(createHash('sha256').update(part).digest())
  return hash.digest('hex').slice(0, 16)
}

/**
 * Menulis `sw.js` ke folder hasil build, dan memberi `index.html` tanda versi yang sama
 * (`<meta name="agam-build">`). Isi yang sama selalu menghasilkan versi yang sama, jadi deploy tanpa
 * perubahan di web tidak membuat siapa pun mengunduh ulang.
 */
export function writeServiceWorker(dir: string, source: string) {
  const read = (name: string) => readFileSync(join(dir, name))
  // Namanya memuat sidik jari isinya.
  const assets = readdirSync(join(dir, 'assets'))
    .sort()
    .map((name) => `/assets/${name}`)
  let html = read('index.html').toString()
  // Ikut berganti bersama halamannya, seperti berkas di `assets/`.
  const scripts = SCRIPTS.map((name) => {
    if (!html.includes(`"/${name}"`)) throw new Error(`index.html tidak memuat /${name}`)
    const url = `/${name}?v=${sha(read(name))}`
    html = html.replace(`"/${name}"`, `"${url}"`)
    return url
  })
  const files = [...assets, ...scripts, `/${LOGO}`]
  const version = sha(source, html, read(LOGO), files.join('\n'))
  writeFileSync(
    join(dir, 'index.html'),
    html.replace('</title>', `</title>\n    <meta name="agam-build" content="${version}" />`),
  )
  writeFileSync(
    join(dir, 'sw.js'),
    `const VERSION = ${JSON.stringify(version)}\nconst FILES = ${JSON.stringify(files)}\n${source}`,
  )
  const names = files.map((url) => url.slice(1).split('?')[0])
  return {
    version,
    files,
    bytes: names.reduce((sum, name) => sum + read(name).length, 0),
    // Yang diunduh, kira-kira: brotli dari server sedikit lebih kecil.
    gzipBytes: names.reduce((sum, name) => {
      const data = read(name)
      return sum + (EXTENSIONS.has(extname(name)) ? gzipSync(data).length : data.length)
    }, 0),
  }
}

/** Hanya di build: di dev server tidak ada `/sw.js`, supaya tidak bentrok dengan MSW. */
export function serviceWorker(): Plugin {
  let root = ''
  return {
    name: 'agam-service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root
    },
    // writeBundle: index.html dan isi public/ sudah ada. Pasang sebelum `precompress`.
    writeBundle: {
      order: 'post',
      sequential: true,
      handler({ dir }) {
        if (!dir) this.error('Folder hasil build tidak diketahui')
        const result = writeServiceWorker(dir, readFileSync(join(root, SOURCE), 'utf8'))
        const mb = (bytes: number) => (bytes / 1e6).toFixed(2)
        console.log(
          `service worker ${result.version}: ${result.files.length} berkas, unduhan ${mb(result.gzipBytes)} MB (${mb(result.bytes)} MB di perangkat)`,
        )
      },
    },
  }
}
