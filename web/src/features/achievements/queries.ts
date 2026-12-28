import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { currentUserQuery, useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { readServerClock, serverNow } from '@/features/reader/progress/serverClock'
import { keepAchievements } from './kept'
import { keptAchievements, withKnownBadges } from './kept-answer'
import { advance, type Achievements } from './streak'

export type Goal = components['schemas']['ReadingGoal']

const queryKey = ['achievements'] as const

/** Tanggal di tempat pengguna sekarang, mis. "2026-12-26". */
export function localDay(time = serverNow()): string {
  const now = new Date(time)
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Aplikasi bisa tetap terbuka melewati tengah malam. */
function onNewDay(notify: () => void): () => void {
  const timer = setInterval(notify, 30_000)
  document.addEventListener('visibilitychange', notify)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', notify)
  }
}

const achievementsQuery = (today: string) =>
  queryOptions({
    queryKey: [...queryKey, today],
    queryFn: async ({ client, signal }) => {
      const startedAt = Date.now()
      const call = api.GET('/api/achievements', {
        params: { query: { today } },
        signal,
      })
      // Juga bila tanggalnya ditolak karena jam perangkat salah: hari yang benar lalu diminta sendiri.
      void call.then(({ response }) => readServerClock(response, startedAt)).catch(() => {})
      // Server versi lama, mis. setelah rollback: pencapaiannya disembunyikan.
      const answer = await unwrap(call)
        .then(withKnownBadges)
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 404) return null
          throw error
        })
      const user = client.getQueryData(currentUserQuery.queryKey)
      if (user && answer) keepAchievements(user.id, answer)
      return answer
    },
    // Setelah tengah malam: jawaban kemarin, dimajukan, sampai yang baru datang.
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
  })

/**
 * Saat offline: jawaban terakhir di perangkat ini, dimajukan sampai hari ini. `data` `null`: server
 * tidak mengenal pencapaian.
 */
export function useAchievements() {
  const user = useCurrentUser().data?.id
  const isOffline = useOffline()
  const today = useSyncExternalStore(onNewDay, () => localDay())
  const query = useQuery({ ...achievementsQuery(today), enabled: !isOffline })
  const last = query.data ?? (isOffline ? keptAchievements(user) : null)
  return {
    data: last ? advance(last, today) : query.data,
    isOffline,
    error: query.error,
    isFetching: query.isFetching,
    errorUpdateCount: query.errorUpdateCount,
    refetch: query.refetch,
  }
}

export function useSaveGoal({ goal: old, pages_today, today }: Achievements) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (goal: Goal) => {
      // Tercapai karena angkanya diturunkan: itu tidak perlu dirayakan.
      const isReached = pages_today < old && pages_today >= goal
      const body = { goal, ...(isReached && { goal_celebrated_on: today }) }
      return unwrap(api.PATCH('/api/achievements', { body }))
    },
    onSuccess: async (_, goal) => {
      await client.cancelQueries({ queryKey })
      client.setQueriesData<Achievements | null>({ queryKey }, (data) => data && { ...data, goal })
      // Juga bila tersambungnya putus sebelum jawaban yang baru datang.
      const user = client.getQueryData(currentUserQuery.queryKey)?.id
      const kept = keptAchievements(user)
      if (user !== undefined && kept) keepAchievements(user, { ...kept, goal })
      void client.invalidateQueries({ queryKey })
    },
  })
}
