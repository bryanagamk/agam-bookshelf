import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { brotliCompressSync, constants, gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

/** Jenis berkas yang dikompresi. Harus sama dengan `compressible` di internal/server/static.go. */
export const EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.svg', '.json', '.webmanifest', '.wasm'])

/** Salinan hanya disimpan bila menghemat sedikitnya 10%; selain itu cuma memperbesar biner. */
const MAX_RATIO = 0.9

/** Menulis `<berkas>.gz` dan `<berkas>.br` di samping setiap berkas teks dalam `dir`. */
export function precompressDir(dir: string): { files: number; original: number; added: number } {
  const total = { files: 0, original: 0, added: 0 }
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !EXTENSIONS.has(extname(entry.name).toLowerCase())) continue
    const file = join(entry.parentPath, entry.name)
    const data = readFileSync(file)
    const copies = {
      '.gz': gzipSync(data, { level: 9 }),
      '.br': brotliCompressSync(data, {
        params: { [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
      }),
    }
    total.files++
    total.original += data.length
    for (const [suffix, copy] of Object.entries(copies)) {
      if (copy.length > data.length * MAX_RATIO) continue
      writeFileSync(file + suffix, copy)
      total.added += copy.length
    }
  }
  return total
}

/**
 * Mengompresi hasil `vite build` sekali saat build. Server Go memilih salinannya menurut
 * `Accept-Encoding`, jadi tidak ada kompresi per permintaan.
 */
export function precompress(): Plugin {
  return {
    name: 'agam-precompress',
    apply: 'build',
    // writeBundle: index.html dan isi public/ sudah ada di folder hasil build.
    writeBundle: {
      order: 'post',
      sequential: true,
      handler({ dir }) {
        if (!dir) this.error('Folder hasil build tidak diketahui')
        const { files, original, added } = precompressDir(dir)
        const kb = (bytes: number) => (bytes / 1000).toFixed(0)
        console.log(`${files} berkas teks (${kb(original)} KB) dikompresi, salinan ${kb(added)} KB`)
      },
    },
  }
}
