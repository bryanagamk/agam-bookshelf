import type { RouteObject } from 'react-router'

export const adminRoutes: RouteObject[] = [
  { path: 'admin', lazy: () => import('./AdminPage') },
  { path: 'admin/books', lazy: () => import('./BooksPage') },
  { path: 'admin/users', lazy: () => import('./UsersPage') },
]

/** Juga untuk kontributor. */
export const uploadRoutes: RouteObject[] = [
  { path: 'admin/upload', lazy: () => import('./UploadPage') },
]
