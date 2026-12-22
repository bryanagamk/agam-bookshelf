import type { RouteObject } from 'react-router'

/** Tanpa AppShell. */
export const loginRoutes: RouteObject[] = [{ path: 'login', lazy: () => import('./LoginPage') }]

export const profileRoutes: RouteObject[] = [
  { path: 'profile', lazy: () => import('./ProfilePage') },
]
