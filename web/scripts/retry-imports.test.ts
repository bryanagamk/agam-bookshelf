// @vitest-environment node
import { resolve } from 'node:path'
import { build, type Rollup } from 'vite'
import { expect, it } from 'vitest'
import { retryImports } from './retry-imports'

const ENTRY = 'virtual:masuk'

/** Halaman yang memuat `virtual:nanti` belakangan; keduanya memakai `virtual:bersama`. */
async function bundle(entry: string) {
  const sources: Record<string, string> = {
    [ENTRY]: entry,
    'virtual:nanti': `import { a } from 'virtual:bersama'\nexport default a`,
    'virtual:bersama': `export const a = globalThis.a`,
  }
  const result = (await build({
    root: resolve(import.meta.dirname, '..'),
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    build: { write: false, minify: false, rolldownOptions: { input: ENTRY } },
    plugins: [
      { name: 'uji', resolveId: (id) => (id in sources ? id : null), load: (id) => sources[id] },
      retryImports(),
    ],
  })) as Rollup.RollupOutput
  return result.output.map((file) => (file.type === 'chunk' ? file.code : '')).join('\n')
}

it('downloads the files of an import() before the browser imports them', async () => {
  const code = await bundle(
    `import { a } from 'virtual:bersama'\nconsole.log(a, import('virtual:nanti'))`,
  )
  expect(code).toContain('Failed to fetch dynamically imported module')
  expect(code).not.toContain('Unable to preload CSS for ${dep}')
})

it('fails the build when Vite calls its helper something else', async () => {
  await expect(bundle('console.log(1)')).rejects.toThrow('preload-helper')
})
