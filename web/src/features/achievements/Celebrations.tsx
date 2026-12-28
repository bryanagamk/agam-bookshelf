import { lazy, Suspense, useEffect, useState } from 'react'
import { useAchievements } from './queries'
import type { Achievements } from './streak'

/** Gagal dimuat: tidak ada yang ditandai, jadi perayaannya tampil pada kunjungan setelah dimuat ulang. */
const Celebration = lazy(() =>
  import('./Celebration').catch(() => ({ default: () => null })),
)

/** Satu kunjungan ke Beranda: sejak halamannya dibuka, atau sejak aplikasinya tampil lagi. */
export interface Visit {
  since: number
  /** Pengguna sudah mulai memakai halamannya: jangan disela. */
  isBusy: boolean
  /** Paling banyak satu perayaan per kunjungan. */
  isUsed: boolean
}
const newVisit = (): Visit => ({ since: Date.now(), isBusy: false, isUsed: false })

const SIGNS = ['pointerdown', 'wheel', 'keydown'] as const

function useVisit(): Visit {
  const [visit, setVisit] = useState(newVisit)
  useEffect(() => {
    const onSign = () => {
      visit.isBusy = true
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') setVisit(newVisit())
    }
    for (const sign of SIGNS)
      window.addEventListener(sign, onSign, { passive: true, capture: true })
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      for (const sign of SIGNS) window.removeEventListener(sign, onSign, { capture: true })
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [visit])
  return visit
}

const isWaiting = ({ pages_today, goal, goal_celebrated, finished }: Achievements) =>
  finished !== null || (pages_today >= goal && !goal_celebrated)

/**
 * Hanya di Beranda, jadi tidak pernah di atas buku yang sedang dibaca (§5.8
 * docs/rancangan-pencapaian.md). Yang dirayakan harus dari jawaban server selama kunjungan ini:
 * yang lebih lama belum tentu tahu apa yang sudah dirayakan di perangkat lain.
 */
export function Celebrations() {
  const { data, answer, answeredAt, isOffline } = useAchievements()
  const visit = useVisit()
  // Offline tidak diketahui buku mana yang selesai; yang di jawaban terakhir menunggu tersambung lagi.
  const known = isOffline
    ? data && { ...data, finished: null }
    : answeredAt >= visit.since
      ? answer
      : null
  const waiting = known && isWaiting(known) ? known : null
  const [wasNeeded, setWasNeeded] = useState(false)
  if (waiting && !wasNeeded) setWasNeeded(true)
  return (
    wasNeeded && (
      <Suspense>
        <Celebration waiting={waiting} visit={visit} isOffline={isOffline} />
      </Suspense>
    )
  )
}
