import type { RouteObject } from 'react-router'

/** Tanpa AppShell. */
export const loginRoutes: RouteObject[] = [
  { path: 'login', lazy: () => import('./LoginPage') },
  { path: 'invite', lazy: () => import('./InvitePage') },
]

export const profileRoutes: RouteObject[] = [
  { path: 'profile', lazy: () => import('./ProfilePage') },
]
