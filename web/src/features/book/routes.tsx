import type { RouteObject } from 'react-router'
import { RequireAdmin } from '@/features/auth/guards'

export const bookRoutes: RouteObject[] = [
  { path: 'books/:bookId', lazy: () => import('./BookDetailPage') },
  {
    Component: RequireAdmin,
    children: [{ path: 'books/:bookId/edit', lazy: () => import('./BookEditPage') }],
  },
]
