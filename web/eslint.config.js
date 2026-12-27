import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'

const RESTRICTED_IMPORTS = [
  { name: 'sonner', message: "Pakai `toast` dari '@/components/toast'." },
  { name: 'cn', message: "Pakai `cn` dari '@/lib/utils'." },
]

export default defineConfig([
  globalIgnores(['dist', 'node_modules', 'src/api/schema.ts']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
    },
  },
  {
    files: ['src/pwa/sw.js'],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: globals.serviceworker },
  },
  {
    // Kode shadcn/ui: varian dan hook-nya memang diekspor dari file komponennya.
    files: ['src/components/ui/**/*.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/components/toast.tsx', 'src/components/ui/sonner.tsx'],
    rules: { 'no-restricted-imports': ['error', ...RESTRICTED_IMPORTS] },
  },
  {
    // Kode menu besar dan tidak dibutuhkan untuk menampilkan halaman.
    files: ['src/{app,features}/**/*.{ts,tsx}'],
    ignores: [
      // Dimuat belakangan lewat `deferMenu`.
      'src/app/UserMenu.tsx',
      'src/features/admin/UserActions.tsx',
      'src/features/book/{AdminMenu,StatusMenu}.tsx',
      'src/features/shelves/{OwnerMenu,ShelfMenuContent}.tsx',
      // Sudah terpisah dari halaman lain.
      'src/app/dev/**',
      'src/features/reader/**',
      'src/features/annotations/**',
      '**/*.test.tsx',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        ...RESTRICTED_IMPORTS,
        {
          name: '@/components/ui/dropdown-menu',
          message: 'Taruh menunya di berkas sendiri dan muat dengan `deferMenu` (components/deferred.tsx).',
        },
      ],
    },
  },
])
