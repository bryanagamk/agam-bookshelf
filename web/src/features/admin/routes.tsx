import type { RouteObject } from 'react-router'

export const adminRoutes: RouteObject[] = [
  { path: 'admin', lazy: () => import('./AdminPage') },
  { path: 'admin/upload', lazy: () => import('./UploadPage') },
  { path: 'admin/users', lazy: () => import('./UsersPage') },
]
