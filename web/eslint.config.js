import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'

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
    // Kode shadcn/ui: varian dan hook-nya memang diekspor dari file komponennya.
    files: ['src/components/ui/**/*.tsx'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/components/toast.tsx', 'src/components/ui/sonner.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        { name: 'sonner', message: "Pakai `toast` dari '@/components/toast'." },
        { name: 'cn', message: "Pakai `cn` dari '@/lib/utils'." },
      ],
    },
  },
])
