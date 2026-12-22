// @vitest-environment node
import { randomBytes } from 'node:crypto'
import type { Rollup } from 'vite'
import { describe, expect, it } from 'vitest'
import { checkBundle } from './bundle-budget'

interface FakeChunk {
  kb?: number
  isEntry?: boolean
  imports?: string[]
  dynamicImports?: string[]
  moduleIds?: string[]
}

function bundle(chunks: Record<string, FakeChunk>): Rollup.OutputBundle {
  return Object.fromEntries(
    Object.entries(chunks).map(([fileName, { kb = 1, ...chunk }]) => [
      fileName,
      {
        type: 'chunk',
        fileName,
        name: fileName,
        // Heksadesimal acak: ukuran gzip-nya kira-kira separuh jumlah karakter.
        code: randomBytes(kb * 1000).toString('hex'),
        isEntry: false,
        imports: [],
        dynamicImports: [],
        moduleIds: [],
        facadeModuleId: chunk.moduleIds?.[0] ?? null,
        ...chunk,
      },
    ]),
  ) as unknown as Rollup.OutputBundle
}

describe('checkBundle', () => {
  it('counts static imports, and pages on top of the shell', () => {
    const { rows, violations } = checkBundle(
      bundle({
        'main.js': { kb: 40, isEntry: true, imports: ['vendor.js'], dynamicImports: ['Page.js'] },
        'vendor.js': { kb: 40 },
        'Page.js': { kb: 40, imports: ['vendor.js'] },
      }),
      100,
    )
    expect(rows.map((row) => row.name)).toEqual(['(kerangka)', 'Page.js'])
    expect(rows[0]!.gzipBytes).toBeGreaterThan(80_000)
    expect(rows[0]!.gzipBytes).toBeLessThan(100_000)
    expect(violations).toHaveLength(1)
    expect(violations[0]).toContain('Page.js')
  })

  it('leaves the lazy reader out of the budget', () => {
    const { violations } = checkBundle(
      bundle({
        'main.js': { isEntry: true, dynamicImports: ['Reader.js'] },
        'Reader.js': { kb: 500, moduleIds: ['/w/src/features/reader/ReaderPage.tsx'] },
      }),
      100,
    )
    expect(violations).toEqual([])
  })

  it.each([
    '/w/node_modules/.pnpm/msw@2.15.0/node_modules/msw/lib/index.mjs',
    '/w/src/mocks/handlers.generated.ts',
    '/w/src/app/dev/start-mocks.ts',
  ])('rejects dev-only module %s in any chunk', (id) => {
    const { violations } = checkBundle(
      bundle({ 'main.js': { isEntry: true }, 'lazy.js': { moduleIds: [id] } }),
      100,
    )
    expect(violations[0]).toContain(id)
  })

  it.each([
    'src/app/dev/desain/gambar.png',
    'node_modules/@fontsource-variable/literata/files/literata-latin-wght-normal.woff2',
  ])('rejects dev-only asset %s', (id) => {
    const files = bundle({ 'main.js': { isEntry: true } })
    files['aset'] = {
      type: 'asset',
      fileName: 'aset',
      originalFileNames: [id],
    } as unknown as Rollup.OutputAsset
    expect(checkBundle(files, 100).violations).toEqual([expect.stringContaining(id)])
  })

  it('fails when there is nothing to measure', () => {
    expect(checkBundle({}, 100).violations).toHaveLength(1)
  })
})
