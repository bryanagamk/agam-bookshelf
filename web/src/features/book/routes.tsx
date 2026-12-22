import type { RouteObject } from 'react-router'

export const bookRoutes: RouteObject[] = [
  { path: 'books/:bookId', lazy: () => import('./BookDetailPage') },
  { path: 'books/:bookId/edit', lazy: () => import('./BookEditPage') },
]
