import type { RouteObject } from 'react-router'
import { achievementsRoutes } from '@/features/achievements/routes'
import { adminRoutes, uploadRoutes } from '@/features/admin/routes'
import { annotationsPageRoutes } from '@/features/annotations-page/routes'
import { loginRoutes, profileRoutes } from '@/features/auth/routes'
import { RequireAdmin, RequireUploader, RequireUser } from '@/features/auth/guards'
import { bookRoutes } from '@/features/book/routes'
import { catalogRoutes } from '@/features/catalog/routes'
import { homeRoutes } from '@/features/home/routes'
import { shelvesRoutes } from '@/features/shelves/routes'
import { AppShell } from './AppShell'
import { FirstPageLoading } from './boot'
import { readerRoutes } from './reader-routes'
import { RootLayout } from './RootLayout'
import { NotFoundPage, PageError, RouteErrorPage } from './status-pages'

// Galeri komponen dan pratinjau desain; kedua cabang ini hilang dari build produksi.
const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      { path: '_komponen', lazy: () => import('./dev/ComponentGallery') },
      { path: '_desain/katalog', lazy: () => import('./dev/desain/CatalogPreview') },
      { path: '_desain/buku/:id', lazy: () => import('./dev/desain/BookPreview') },
    ]
  : []
const devFullScreenRoutes: RouteObject[] = import.meta.env.DEV
  ? [{ path: '_desain/reader', lazy: () => import('./dev/desain/ReaderPreview') }]
  : []

/** Hanya merangkai: setiap halaman dimiliki dan di-lazy-load oleh `routes.tsx` fiturnya. */
export const routes: RouteObject[] = [
  {
    Component: RootLayout,
    ErrorBoundary: RouteErrorPage,
    HydrateFallback: FirstPageLoading,
    children: [
      ...loginRoutes,
      { element: <RequireUser fullScreen />, children: readerRoutes },
      ...devFullScreenRoutes,
      {
        Component: AppShell,
        children: [
          {
            // Di dalam kerangka, supaya navigasinya tetap ada.
            ErrorBoundary: PageError,
            children: [
              {
                element: <RequireUser />,
                children: [
                  ...homeRoutes,
                  ...achievementsRoutes,
                  ...catalogRoutes,
                  ...bookRoutes,
                  ...shelvesRoutes,
                  ...annotationsPageRoutes,
                  { Component: RequireAdmin, children: adminRoutes },
                  { Component: RequireUploader, children: uploadRoutes },
                  ...profileRoutes,
                ],
              },
              ...devRoutes,
              { path: '*', Component: NotFoundPage },
            ],
          },
        ],
      },
    ],
  },
]
