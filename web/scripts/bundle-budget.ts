import { gzipSync } from 'node:zlib'
import type { Plugin, Rollup } from 'vite'

/** PRD §5: bundle awal SPA (tanpa reader) < 200 KB gzip. */
const DEFAULT_LIMIT_KB = 200

/** Tidak boleh ikut build: MSW, data mock, halaman khusus dev, dan huruf sampul contoh. */
const DEV_ONLY = [
  /\/node_modules\/(\.pnpm\/)?@?msw/,
  /\bsrc\/mocks\//,
  /\bsrc\/app\/dev\//,
  /@fontsource-variable[+/]literata/,
]
const READER = /\/src\/features\/reader\/|\/src\/app\/ReaderPlaceholderPage/

export interface BudgetReport {
  /** Ukuran gzip per titik masuk: kerangka aplikasi, lalu kerangka + chunk tiap halaman. */
  rows: { name: string; gzipBytes: number }[]
  violations: string[]
}

const gzipSize = (source: string | Uint8Array) => gzipSync(source, { level: 9 }).length

export function checkBundle(bundle: Rollup.OutputBundle, limitKb: number): BudgetReport {
  const chunks = Object.values(bundle).filter((output) => output.type === 'chunk')
  const violations: string[] = []

  for (const chunk of chunks) {
    const leaked = chunk.moduleIds.filter((id) => DEV_ONLY.some((pattern) => pattern.test(id)))
    if (leaked.length > 0)
      violations.push(`${chunk.fileName} memuat modul khusus dev: ${leaked[0]}`)
  }

  for (const output of Object.values(bundle)) {
    if (output.type !== 'asset') continue
    // Path relatif terhadap root proyek, mis. `src/app/dev/desain/sampul.css`.
    const leaked = output.originalFileNames.find((id) => DEV_ONLY.some((dev) => dev.test(id)))
    if (leaked) violations.push(`${output.fileName} adalah aset khusus dev: ${leaked}`)
  }

  /** Semua file yang harus diunduh sebelum chunk bisa berjalan (import statis + CSS-nya). */
  function requiredFiles(fileName: string, seen = new Set<string>()): Set<string> {
    const chunk = bundle[fileName]
    if (seen.has(fileName) || chunk?.type !== 'chunk') return seen
    seen.add(fileName)
    chunk.viteMetadata?.importedCss.forEach((css) => seen.add(css))
    chunk.imports.forEach((imported) => requiredFiles(imported, seen))
    return seen
  }

  function totalSize(files: Set<string>): number {
    let total = 0
    for (const file of files) {
      const output = bundle[file]
      if (output) total += gzipSize(output.type === 'chunk' ? output.code : output.source)
    }
    return total
  }

  const rows: BudgetReport['rows'] = []
  for (const entry of chunks.filter((chunk) => chunk.isEntry)) {
    const base = requiredFiles(entry.fileName)
    rows.push({ name: '(kerangka)', gzipBytes: totalSize(base) })
    // Halaman di-import dinamis oleh chunk mana pun yang termasuk kerangka.
    const pages = new Set(
      chunks.filter((chunk) => base.has(chunk.fileName)).flatMap((chunk) => chunk.dynamicImports),
    )
    for (const page of pages) {
      const output = bundle[page]
      if (output?.type !== 'chunk' || READER.test(output.facadeModuleId ?? '')) continue
      rows.push({ name: output.name, gzipBytes: totalSize(requiredFiles(page, new Set(base))) })
    }
  }
  if (rows.length === 0) violations.push('tidak ada chunk entry untuk diukur')

  for (const row of rows) {
    if (row.gzipBytes >= limitKb * 1000) {
      violations.push(
        `${row.name}: ${(row.gzipBytes / 1000).toFixed(1)} KB gzip, batas ${limitKb} KB`,
      )
    }
  }
  return { rows, violations }
}

/** Menggagalkan `vite build` bila bundle awal terlalu besar atau kode mock ikut terbawa. */
export function bundleBudget(): Plugin {
  return {
    name: 'agam-bundle-budget',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const limitKb = Number(process.env.BUNDLE_LIMIT_KB ?? DEFAULT_LIMIT_KB)
        const { rows, violations } = checkBundle(bundle, limitKb)
        const largest = Math.max(...rows.map((row) => row.gzipBytes))
        if (process.env.BUNDLE_REPORT) {
          for (const row of rows) {
            console.log(`  ${row.name.padEnd(20)} ${(row.gzipBytes / 1000).toFixed(1)} KB gzip`)
          }
        }
        if (violations.length > 0) {
          this.error(`Pemeriksaan bundle gagal:\n- ${violations.join('\n- ')}`)
        }
        console.log(
          `bundle awal terbesar ${(largest / 1000).toFixed(1)} KB gzip (batas ${limitKb} KB), tanpa kode mock`,
        )
      },
    },
  }
}
