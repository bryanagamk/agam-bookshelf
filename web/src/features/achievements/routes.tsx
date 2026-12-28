import type { RouteObject } from 'react-router'
import { achievementsPath } from './path'

export const achievementsRoutes: RouteObject[] = [
  { path: achievementsPath, lazy: () => import('./AchievementsPage') },
]
