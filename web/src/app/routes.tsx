import type { RouteObject } from 'react-router'
import { adminRoutes, uploadRoutes } from '@/features/admin/routes'
import { annotationsPageRoutes } from '@/features/annotations-page/routes'
import { loginRoutes, profileRoutes } from '@/features/auth/routes'
import { RequireAdmin, RequireUploader, RequireUser } from '@/features/auth/guards'
import { bookRoutes } from '@/features/book/routes'
import { catalogRoutes } from '@/features/catalog/routes'
import { shelvesRoutes } from '@/features/shelves/routes'
import { AppShell } from './AppShell'
import { readerRoutes } from './reader-routes'
import { RootLayout } from './RootLayout'
import { InitialLoading, NotFoundPage, PageError, RouteErrorPage } from './status-pages'

// Galeri komponen dan pratinjau desain; kedua cabang ini hilang dari build produksi.
const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      { path: '_komponen', lazy: () => import('./dev/ComponentGallery') },
      { path: '_desain/katalog', lazy: () => import('./dev/desain/CatalogPreview') },
      { path: '_desain/buku/:id', lazy: () => import('./dev/desain/BookPreview') },
    ]
  : []
const devFullScreenRoutes: RouteObject[] = import.meta.env.DEV
  ? [
      { path: '_desain/reader', lazy: () => import('./dev/desain/ReaderPreview') },
      {
        // Kerangkanya sendiri: navigasi yang diusulkan berbeda dari `AppShell`.
        lazy: () => import('./dev/desain/beranda/PreviewShell'),
        children: [
          { path: '_desain/beranda', lazy: () => import('./dev/desain/beranda/HomePreview') },
          {
            path: '_desain/beranda/pencapaian',
            lazy: () => import('./dev/desain/beranda/AchievementsPreview'),
          },
          {
            path: '_desain/katalog-seri',
            lazy: () => import('./dev/desain/beranda/SeriesCatalogPreview'),
          },
        ],
      },
    ]
  : []

/** Hanya merangkai: setiap halaman dimiliki dan di-lazy-load oleh `routes.tsx` fiturnya. */
export const routes: RouteObject[] = [
  {
    Component: RootLayout,
    ErrorBoundary: RouteErrorPage,
    HydrateFallback: InitialLoading,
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
