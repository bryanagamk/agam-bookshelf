import type { RouteObject } from 'react-router'
import { adminRoutes } from '@/features/admin/routes'
import { annotationsPageRoutes } from '@/features/annotations-page/routes'
import { loginRoutes, profileRoutes } from '@/features/auth/routes'
import { bookRoutes } from '@/features/book/routes'
import { catalogRoutes } from '@/features/catalog/routes'
import { shelvesRoutes } from '@/features/shelves/routes'
import { AppShell } from './AppShell'
import { readerRoutes } from './reader-routes'
import { RootLayout } from './RootLayout'
import { InitialLoading, NotFoundPage, RouteErrorPage } from './status-pages'

// Galeri komponen; cabang ini hilang dari build produksi.
const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [{ path: '_komponen', lazy: () => import('./dev/ComponentGallery') }]
  : []

/** Hanya merangkai: setiap halaman dimiliki dan di-lazy-load oleh `routes.tsx` fiturnya. */
export const routes: RouteObject[] = [
  {
    Component: RootLayout,
    ErrorBoundary: RouteErrorPage,
    HydrateFallback: InitialLoading,
    children: [
      ...loginRoutes,
      ...readerRoutes,
      {
        Component: AppShell,
        children: [
          ...catalogRoutes,
          ...bookRoutes,
          ...shelvesRoutes,
          ...annotationsPageRoutes,
          ...adminRoutes,
          ...profileRoutes,
          ...devRoutes,
          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },
]
