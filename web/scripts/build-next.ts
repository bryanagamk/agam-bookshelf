// Membangun binary server kedua untuk test browser: aplikasi yang sama, seolah-olah versi berikutnya
// (judul halaman Profil berbeda). Dijalankan `make e2e` sesudah `make build`, dari folder web/.
// Hasil build yang asli tidak disentuh: Go diberi berkas penggantinya lewat `-overlay`.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const APP = resolve('dist/app')
const [output] = process.argv.slice(2)
if (!output) throw new Error('usage: node scripts/build-next.ts <binary>')

const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))

const folder = mkdtempSync(join(tmpdir(), 'agam-next-'))
try {
  const next = join(folder, 'app')
  let changed = false
  await build({
    logLevel: 'warn',
    build: { outDir: next, emptyOutDir: true },
    plugins: [
      {
        name: 'agam-next-version',
        enforce: 'pre',
        transform(code, id) {
          if (!id.endsWith('/ProfilePage.tsx')) return
          changed = code.includes('title="Profil"')
          return code.replace('title="Profil"', 'title="Profil versi berikutnya"')
        },
      },
    ],
  })
  if (!changed) throw new Error('ProfilePage.tsx tidak lagi memuat title="Profil"')
  // Kosong: berkas itu tidak ada di versi berikutnya.
  const replace = Object.fromEntries(filesIn(APP).map((name) => [join(APP, name), '']))
  for (const name of filesIn(next)) replace[join(APP, name)] = join(next, name)
  const overlay = join(folder, 'overlay.json')
  writeFileSync(overlay, JSON.stringify({ Replace: replace }))
  execFileSync(
    'go',
    ['build', '-trimpath', '-overlay', overlay, '-o', resolve(output), './cmd/server'],
    { cwd: resolve('..'), env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'inherit' },
  )
} finally {
  rmSync(folder, { recursive: true, force: true })
}
