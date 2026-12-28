import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useMemo, useSyncExternalStore } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { currentUserQuery, useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { localDay, readServerClock } from '@/features/reader/progress/serverClock'
import { subscribePending } from '@/lib/pending'
import { waitingReads } from '@/lib/read-pages'
import { coverReads, unsentReads } from '@/lib/read-queue'
import { keepAchievements } from './kept'
import { keptAchievements, withKnownBadges } from './kept-answer'
import { advance, type Achievements } from './streak'

export type Goal = components['schemas']['ReadingGoal']

const queryKey = ['achievements'] as const

/** Aplikasi bisa tetap terbuka melewati tengah malam. */
function onNewDay(notify: () => void): () => void {
  const timer = setInterval(notify, 30_000)
  document.addEventListener('visibilitychange', notify)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', notify)
  }
}

/** Bacaan yang belum terkirim selama ini tidak menahan kartunya. */
const SEND_TIMEOUT_MS = 4000

/** Catatan dulu, baru pencapaiannya: jawabannya lalu sudah memuat yang baru saja dibaca. */
async function sendReadsFirst(client: QueryClient, user: number | undefined): Promise<void> {
  if (user === undefined || waitingReads(user).length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SEND_TIMEOUT_MS)
  })
  const sent = import('@/features/reader/reading/send').then(({ sendReads }) =>
    sendReads(client, user),
  )
  await Promise.race([sent.catch(() => {}), timeout])
  clearTimeout(timer)
}

const achievementsQuery = (today: string) =>
  queryOptions({
    queryKey: [...queryKey, today],
    queryFn: async ({ client, signal }) => {
      await sendReadsFirst(client, client.getQueryData(currentUserQuery.queryKey)?.id)
      const covered = coverReads()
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
      covered()
      return answer
    },
    // Setelah tengah malam: jawaban kemarin, dimajukan, sampai yang baru datang.
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
  })

/** Setelah bacaan terkirim. Juga bila tidak sedang tampil: jawabannya disimpan untuk saat offline. */
export function refreshAchievements(client: QueryClient): void {
  void client.invalidateQueries({ queryKey })
  void client.prefetchQuery(achievementsQuery(localDay()))
}

/**
 * Ditambah yang dibaca di perangkat ini dan belum terkirim. Saat offline: jawaban terakhir di perangkat ini, dimajukan sampai hari ini. `data` `null`: server
 * tidak mengenal pencapaian.
 */
export function useAchievements() {
  const user = useCurrentUser().data?.id
  const isOffline = useOffline()
  const today = useSyncExternalStore(onNewDay, () => localDay())
  const query = useQuery({ ...achievementsQuery(today), enabled: !isOffline })
  const unsent = useSyncExternalStore(subscribePending, () => unsentReads(user))
  const unsentPerDay = useMemo(() => new Map(JSON.parse(unsent) as [string, number][]), [unsent])
  const last = query.data ?? (isOffline ? keptAchievements(user) : null)
  return {
    data: last ? advance(last, today, unsentPerDay) : query.data,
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
