import type { RouteObject } from 'react-router'

export const catalogRoutes: RouteObject[] = [{ index: true, lazy: () => import('./CatalogPage') }]
