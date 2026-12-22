// Titik registrasi reader (FE-2). Route ini layar penuh, di luar AppShell. Jangan meng-import
// pdf.js dari routes.tsx-nya: ia akan masuk bundle awal dan build gagal (scripts/bundle-budget.ts).
export { readerRoutes } from '@/features/reader/routes'
