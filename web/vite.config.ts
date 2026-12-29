import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { bootScreen } from './scripts/boot-screen.ts'
import { bundleBudget } from './scripts/bundle-budget.ts'
import { precompress } from './scripts/precompress.ts'
import { retryImports } from './scripts/retry-imports.ts'
import { serviceWorker } from './scripts/service-worker.ts'
import { thirdPartyNotices } from './scripts/third-party-notices.ts'

// Go server address used by the dev proxy (see `make dev`).
const apiTarget = process.env.VITE_API_TARGET ?? 'http://localhost:8080'

// Dev-only static files for the MSW mocks (AB-002): mockServiceWorker.js and the sample
// PDF/cover the mocked getBookFile/getBookCover redirect to. Served by the dev server only, so
// they never end up in the production build (web/dist/app).
const mockPublicDir = fileURLToPath(new URL('./src/mocks/public', import.meta.url))
const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
}

function mockPublic(): Plugin {
  return {
    name: 'agam-mock-public',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let pathname: string
        try {
          pathname = decodeURIComponent((req.url ?? '/').split('?')[0])
        } catch {
          return next() // malformed escape such as /%E0%A4%A
        }
        const file = normalize(join(mockPublicDir, pathname))
        if (
          !file.startsWith(mockPublicDir + '/') ||
          !existsSync(file) ||
          !statSync(file).isFile()
        ) {
          return next()
        }
        res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(readFileSync(file))
      })
    },
  }
}

// Tailwind membaca semua file di src. Kelas yang hanya dipakai halaman dev tidak perlu ikut build.
function skipDevStyles(): Plugin {
  return {
    name: 'agam-skip-dev-styles',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/index.css')) return `${code}\n@source not './app/dev';\n`
    },
  }
}

export default defineConfig({
  plugins: [
    skipDevStyles(),
    react(),
    tailwindcss(),
    mockPublic(),
    retryImports(),
    bootScreen(),
    bundleBudget(),
    thirdPartyNotices(),
    serviceWorker(),
    precompress(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
      '/opds': { target: apiTarget, changeOrigin: false },
      '/healthz': { target: apiTarget, changeOrigin: false },
    },
  },
  build: {
    // Output goes to web/dist/app (NOT web/dist) so the committed
    // web/dist/.gitkeep survives `vite build` and `go:embed all:dist`
    // always compiles on a fresh clone. See web/embed.go.
    outDir: 'dist/app',
    emptyOutDir: true,
  },
  test: {
    environment: 'jsdom',
    include: ['{src,scripts}/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test-setup.ts'],
    // Untuk mesin yang sibuk, bukan batas kinerja. Lebih lama dari `asyncUtilTimeout` di test-setup.ts,
    // supaya kegagalan menyebut elemen yang ditunggu.
    testTimeout: 30_000,
  },
})
