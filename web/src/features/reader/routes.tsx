import type { RouteObject } from 'react-router'

/** Full screen, outside the app shell. Keep pdf.js out of this file; pages load through `lazy`. */
export const readerRoutes: RouteObject[] = [
  { path: 'read/:bookId', lazy: () => import('./ReaderPage') },
  // Playgrounds. `DEV` is constant in builds, which drops the routes and their chunks.
  ...(import.meta.env.DEV
    ? [
        { path: 'dev/reader', lazy: () => import('./demo/ReaderDemo') },
        { path: 'dev/highlight', lazy: () => import('../annotations/demo/HighlightDemo') },
      ]
    : []),
]
