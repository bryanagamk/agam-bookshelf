import type { Plugin } from 'vite'

const HELPER = '\0vite/preload-helper.js'

/**
 * Supaya `careful` di src/lib/preload.ts bisa bekerja: berkas itu menggantikan modul bawaan Vite, yang
 * dipanggil sebagai `__vitePreload(() => import(…), [berkas yang dibutuhkan])`.
 */
export function retryImports(): Plugin {
  let used = false
  return {
    name: 'agam-retry-imports',
    apply: 'build',
    enforce: 'pre',
    configResolved({ base }) {
      if (base !== '/') throw new Error('src/lib/preload.ts menganggap aplikasinya ada di "/"')
    },
    load(id) {
      if (id !== HELPER) return
      used = true
      return `export { preload as __vitePreload } from '/src/lib/preload.ts'`
    },
    buildEnd(error) {
      // Nama ini bukan API Vite, jadi bisa berganti di versi berikutnya.
      if (!error && !used) this.error(`Vite tidak lagi memakai ${HELPER.slice(1)}`)
    },
  }
}
