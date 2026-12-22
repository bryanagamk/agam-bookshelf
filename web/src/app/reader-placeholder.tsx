import type { RouteObject } from 'react-router'

/** Sementara sampai fitur reader terpasang (lihat ./reader-routes.ts), lalu hapus file ini. */
export const readerRoutes: RouteObject[] = [
  { path: 'read/:bookId', lazy: () => import('./ReaderPlaceholderPage') },
]
