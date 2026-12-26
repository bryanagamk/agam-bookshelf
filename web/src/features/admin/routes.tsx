import type { RouteObject } from 'react-router'

export const adminRoutes: RouteObject[] = [
  { path: 'admin', lazy: () => import('./AdminPage') },
  { path: 'admin/books', lazy: () => import('./BooksPage') },
  { path: 'admin/users', lazy: () => import('./UsersPage') },
  { path: 'admin/users/:userId', lazy: () => import('./activity/UserPage') },
  {
    path: 'admin/users/:userId/shelves/:shelfId',
    lazy: () => import('./activity/UserShelfPage'),
  },
  {
    path: 'admin/users/:userId/annotations/:bookId',
    lazy: () => import('./activity/UserAnnotationsPage'),
  },
]

/** Juga untuk kontributor. */
export const uploadRoutes: RouteObject[] = [
  { path: 'admin/upload', lazy: () => import('./UploadPage') },
]
