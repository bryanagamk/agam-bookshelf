import type { RouteObject } from 'react-router'

export const shelvesRoutes: RouteObject[] = [
  { path: 'shelves', lazy: () => import('./ShelvesPage') },
  { path: 'shelves/:shelfId', lazy: () => import('./ShelfPage') },
]
