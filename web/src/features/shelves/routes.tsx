import type { RouteObject } from 'react-router'
import { OFFLINE_SHELF } from '@/features/offline/shelf'
import { MY_BOOKS_SHELF } from './my-books'

export const shelvesRoutes: RouteObject[] = [
  { path: 'shelves', lazy: () => import('./ShelvesPage') },
  { path: OFFLINE_SHELF.slice(1), lazy: () => import('@/features/offline/OfflineShelfPage') },
  { path: MY_BOOKS_SHELF.slice(1), lazy: () => import('./MyBooksPage') },
  { path: 'shelves/:shelfId', lazy: () => import('./ShelfPage') },
]
