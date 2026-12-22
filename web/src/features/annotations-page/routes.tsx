import type { RouteObject } from 'react-router'

export const annotationsPageRoutes: RouteObject[] = [
  { path: 'annotations', lazy: () => import('./AnnotationsPage') },
]
