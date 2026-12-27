import type { RouteObject } from 'react-router'
import { OFFLINE_SHELF } from '@/features/offline/shelf'

export const shelvesRoutes: RouteObject[] = [
  { path: 'shelves', lazy: () => import('./ShelvesPage') },
  { path: OFFLINE_SHELF.slice(1), lazy: () => import('@/features/offline/OfflineShelfPage') },
  { path: 'shelves/:shelfId', lazy: () => import('./ShelfPage') },
]
