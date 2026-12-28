import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import type { components } from '@/api/schema'
import { currentUserQuery, useCurrentUser } from '@/features/auth/current-user'
import { useOffline } from '@/features/auth/use-offline'
import { localDay, readServerClock } from '@/features/reader/progress/serverClock'
import { subscribePending } from '@/lib/pending'
import { waitingReads } from '@/lib/read-pages'
import { forgetCovered, sentReads, unsentReads } from '@/lib/read-queue'
import { isOlder, KEY, keepAchievements } from './kept'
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
      const user = client.getQueryData(currentUserQuery.queryKey)?.id
      await sendReadsFirst(client, user)
      const covered = user === undefined ? {} : sentReads(user)
      const startedAt = Date.now()
      const call = api.GET('/api/achievements', {
        params: { query: { today } },
        signal,
      })
      // Juga bila tanggalnya ditolak karena jam perangkat salah: hari yang benar lalu diminta sendiri.
      void call.then(({ response }) => readServerClock(response, startedAt)).catch(() => {})
      // Server versi lama, mis. setelah rollback: pencapaiannya disembunyikan.
      const answer = await unwrap(call)
        .then((answer): Achievements => ({
          ...withKnownBadges(answer),
          covered,
          askedAt: startedAt,
        }))
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 404) return null
          throw error
        })
      const isSame = client.getQueryData(currentUserQuery.queryKey)?.id === user
      if (user !== undefined && isSame && answer) {
        keepAchievements(user, answer)
        forgetCovered(user, covered, today)
        // Sementara itu jendela lain sudah menerima yang lebih baru.
        const kept = keptAchievements(user)
        if (kept?.today === today && isOlder(answer, kept)) return kept
      }
      return answer
    },
    // Setelah tengah malam: jawaban kemarin, dimajukan, sampai yang baru datang.
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 0,
  })

/** Tanpa waktunya: jawaban yang isinya sama lalu tetap objek yang sama, dan efek yang memakainya tidak berulang. */
function withoutTime(answer: Achievements | null): Achievements | null {
  if (!answer) return null
  const shown = { ...answer }
  delete shown.askedAt
  return shown
}

/** Setelah bacaan terkirim. Juga bila tidak sedang tampil: jawabannya disimpan untuk saat offline. */
export function refreshAchievements(client: QueryClient): void {
  void client.invalidateQueries({ queryKey })
  void client.prefetchQuery(achievementsQuery(localDay()))
}

/** Yang diterima tab lain, mis. dari buku yang sedang dibaca di sana. */
function useNewerAnswer(user: number | undefined, today: string): void {
  const client = useQueryClient()
  useEffect(() => {
    const onStorage = ({ key }: StorageEvent) => {
      const answer = key === KEY ? keptAchievements(user) : null
      if (answer?.today !== today) return
      client.setQueryData(achievementsQuery(today).queryKey, (shown) =>
        isOlder(answer, shown) ? shown : answer,
      )
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [client, user, today])
}

/**
 * Ditambah yang dibaca di perangkat ini dan belum terkirim. Saat offline: jawaban terakhir di perangkat ini, dimajukan sampai hari ini. `data` `null`: server
 * tidak mengenal pencapaian.
 */
export function useAchievements() {
  const user = useCurrentUser().data?.id
  const isOffline = useOffline()
  const today = useSyncExternalStore(onNewDay, () => localDay())
  const query = useQuery({
    ...achievementsQuery(today),
    select: withoutTime,
    enabled: !isOffline,
  })
  useNewerAnswer(user, today)
  const last = query.data ?? (isOffline ? keptAchievements(user) : null)
  const unsent = useSyncExternalStore(subscribePending, () => unsentReads(user, last?.covered))
  const unsentPerDay = useMemo(() => new Map(JSON.parse(unsent) as [string, number][]), [unsent])
  return {
    data: last ? advance(last, today, unsentPerDay) : query.data,
    /** Dari server, tanpa yang belum terkirim, dan kapan ia menjawab; 0 bila belum untuk hari ini. */
    answer: query.data,
    answeredAt: query.dataUpdatedAt,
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
    mutationFn: async (goal: Goal) => {
      // Yang tampil bisa lebih lama dari yang dibaca di perangkat lain.
      const latest =
        goal < old ? await client.fetchQuery(achievementsQuery(today)).catch(() => null) : null
      const pages = Math.max(pages_today, latest?.pages_today ?? 0)
      // Tercapai karena angkanya diturunkan: itu tidak perlu dirayakan.
      const isReached = pages < (latest?.goal ?? old) && pages >= goal
      const body = { goal, ...(isReached && { goal_celebrated_on: today }) }
      await unwrap(api.PATCH('/api/achievements', { body }))
      return isReached
    },
    onSuccess: async (isReached, goal) => {
      const update = (data: Achievements): Achievements => ({
        ...data,
        goal,
        goal_celebrated: data.goal_celebrated || (isReached && data.today === today),
      })
      await client.cancelQueries({ queryKey })
      client.setQueriesData<Achievements | null>({ queryKey }, (data) => data && update(data))
      // Juga bila tersambungnya putus sebelum jawaban yang baru datang.
      const user = client.getQueryData(currentUserQuery.queryKey)?.id
      const kept = keptAchievements(user)
      if (user !== undefined && kept) keepAchievements(user, update(kept))
      void client.invalidateQueries({ queryKey })
    },
  })
}
