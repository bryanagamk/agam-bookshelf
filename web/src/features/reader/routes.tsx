import type { RouteObject } from 'react-router'

/** Full screen, outside the app shell. Keep pdf.js out of this file; pages load through `lazy`. */
export const readerRoutes: RouteObject[] = [
  { path: 'read/:bookId', lazy: () => import('./ReaderPage') },
  // Playground for local PDFs. `DEV` is constant in builds, which drops the route and its chunk.
  ...(import.meta.env.DEV ? [{ path: 'dev/reader', lazy: () => import('./demo/ReaderDemo') }] : []),
]
