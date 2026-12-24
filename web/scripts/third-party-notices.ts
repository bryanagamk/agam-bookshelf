import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Plugin, Rollup } from 'vite'

const FILE_NAME = 'THIRD_PARTY_NOTICES.txt'
const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i
const LINE = '='.repeat(80)

interface Notice {
  title: string
  text: string
}

const stored = (name: string) =>
  readFileSync(new URL(`./notices/${name}.txt`, import.meta.url), 'utf8')

/** Kode yang disalin ke repo ini, jadi tidak terlihat sebagai paket. */
const COPIED: Notice[] = [
  {
    title:
      'shadcn/ui (https://github.com/shadcn-ui/ui)\nDisalin dan diubah di web/src/components/ui.',
    text: stored('shadcn'),
  },
]

/**
 * Pustaka yang sudah digabung ke dalam berkas pdf.js. `null`: lisensinya ada di pdfjs-dist/wasm.
 * Yang tidak ada di sini menggagalkan build, supaya versi baru pdf.js diperiksa dulu.
 */
const INSIDE_PDFJS: Record<string, Notice | null> = {
  'core-js': {
    title: 'core-js (https://github.com/zloirock/core-js)\nBagian dari pdf.js.',
    text: stored('core-js'),
  },
  brotli: {
    title: 'Brotli (https://github.com/google/brotli)\nBagian dari pdf.js.',
    text: stored('brotli'),
  },
  jbig2: null,
  openjpeg: null,
  qcms: null,
}

/** Berkas sumber dari npm untuk semua yang ada di hasil build. */
function sourceFiles(bundle: Rollup.OutputBundle, root: string): string[] {
  const ids = Object.values(bundle).flatMap((output) =>
    output.type === 'chunk' ? output.moduleIds : output.originalFileNames,
  )
  return ids
    .filter((id) => id.includes('node_modules/'))
    .map((id) => resolve(root, id.replace(/^\0/, '').split('?')[0]!))
}

/** Paket yang di-`@import` CSS: Tailwind menggabungkannya sebelum bundler melihatnya. */
export const cssPackages = (css: string): string[] =>
  [...css.matchAll(/@import\s+['"]((?:@[^/'"]+\/)?[^./'"][^/'"]*)/g)].map((match) => match[1]!)

/** Folder paket yang memuat berkas itu. */
export function packageDir(file: string): string {
  const match = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file.replaceAll('\\', '/'))
  if (!match) throw new Error(`Bukan berkas paket npm: ${file}`)
  return match[0]
}

const licensesIn = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => join(dir, entry.name))
    .sort()

/** Pustaka di dalam satu berkas pdf.js, menurut komentar webpack di versi yang tidak diperkecil. */
export function librariesInside(code: string): string[] {
  const found = code.matchAll(/^(?:\/\/ (?:EXTERNAL )?MODULE:|;\/\/) \.\/(?:node_modules|external)\/((?:@[^/\s]+\/)?[^/\s]+)/gm)
  return [...new Set([...found].map((match) => match[1]!))].sort()
}

function noticesInsidePdfjs(files: string[]): Notice[] {
  const inside = new Set<string>()
  for (const file of files) {
    if (!/\/pdfjs-dist\/.*\.mjs$/.test(file)) continue
    const readable = file.replace(/\.min\.mjs$/, '.mjs')
    for (const name of librariesInside(readFileSync(readable, 'utf8'))) inside.add(name)
  }
  if (files.some((file) => file.includes('/pdfjs-dist/')) && inside.size === 0)
    throw new Error('Isi pdf.js tidak dikenali; periksa librariesInside.')
  return [...inside].sort().flatMap((name) => {
    const notice = INSIDE_PDFJS[name]
    if (notice === undefined)
      throw new Error(`pdf.js memuat pustaka baru: ${name}. Tambahkan lisensinya di INSIDE_PDFJS.`)
    return notice ?? []
  })
}

/** Isi berkasnya, dari semua berkas npm yang ikut ke hasil build. */
export function renderNotices(files: string[]): string {
  const packages = new Map<string, Set<string>>()
  for (const file of files) {
    const root = packageDir(file)
    const licenses = packages.get(root) ?? new Set(licensesIn(root))
    packages.set(root, licenses)
    // Subfolder pdf.js (huruf, CMap, dekoder gambar) punya lisensinya sendiri.
    for (let dir = dirname(file); dir.length > root.length; dir = dirname(dir))
      if (existsSync(dir)) for (const license of licensesIn(dir)) licenses.add(license)
  }

  /** Paket Radix berpuluh-puluh dengan teks yang sama: satu kali saja. */
  const titlesByText = new Map<string, string[]>()
  const add = ({ title, text }: Notice) => {
    const key = text.replaceAll('\r\n', '\n').trim()
    const titles = titlesByText.get(key) ?? []
    if (!titles.includes(title)) titlesByText.set(key, [...titles, title])
  }
  COPIED.forEach(add)
  for (const root of [...packages.keys()].sort()) {
    const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      name: string
      version: string
    }
    const licenses = [...packages.get(root)!]
    if (licenses.length === 0) throw new Error(`Paket ${name} tidak membawa teks lisensi.`)
    for (const license of licenses) {
      const path = license.slice(root.length + 1)
      const isOwn = !path.includes('/') && licenses.length === 1
      const about = isOwn ? '' : ` · ${path}`
      add({ title: `${name} ${version}${about}`, text: readFileSync(license, 'utf8') })
    }
  }
  noticesInsidePdfjs(files).forEach(add)

  const sections = [...titlesByText].map(
    ([text, titles]) => `${LINE}\n${titles.join('\n')}\n${LINE}\n\n${text}\n`,
  )
  return `Agam Bookshelf memuat karya pihak ketiga berikut.\n\n${sections.join('\n')}`
}

/** Menulis `/THIRD_PARTY_NOTICES.txt` untuk paket yang benar-benar ada di bundle. */
export function thirdPartyNotices(): Plugin {
  let root = ''
  return {
    name: 'agam-third-party-notices',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      root = config.root
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const css = readFileSync(join(root, 'src/index.css'), 'utf8')
        const styles = cssPackages(css).map((name) =>
          join(root, 'node_modules', name, 'package.json'),
        )
        try {
          const source = renderNotices([...sourceFiles(bundle, root), ...styles])
          this.emitFile({ type: 'asset', fileName: FILE_NAME, source })
        } catch (error) {
          this.error(`Daftar lisensi gagal dibuat: ${(error as Error).message}`)
        }
      },
    },
  }
}
