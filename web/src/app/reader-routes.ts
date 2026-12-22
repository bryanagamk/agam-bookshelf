// TITIK REGISTRASI READER (FE-2). Untuk memasang reader, ganti HANYA baris export di bawah dengan
//   export { readerRoutes } from '@/features/reader/routes'
// Isi routes.tsx itu: { path: 'read/:bookId', lazy: () => import('./ReaderPage') }, dengan
// ReaderPage mengekspor `Component`. Route ini layar penuh, di luar AppShell. Jangan meng-import
// pdf.js dari routes.tsx: ia akan masuk bundle awal dan build gagal (scripts/bundle-budget.ts).
export { readerRoutes } from './reader-placeholder'
