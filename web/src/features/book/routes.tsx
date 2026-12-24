import type { RouteObject } from 'react-router'
import { RequireUploader } from '@/features/auth/guards'

export const bookRoutes: RouteObject[] = [
  { path: 'books/:bookId', lazy: () => import('./BookDetailPage') },
  {
    Component: RequireUploader,
    children: [{ path: 'books/:bookId/edit', lazy: () => import('./BookEditPage') }],
  },
]
