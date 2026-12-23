import { useCallback, useEffect, useState } from 'react'

/** Hitung mundur berdasarkan jam, jadi tetap benar setelah layar terkunci atau tab dibekukan. */
export function useCountdown() {
  const [{ until, now }, setClock] = useState({ until: 0, now: 0 })
  const running = until > now

  const start = useCallback((seconds: number) => {
    const from = Date.now()
    setClock({ until: from + seconds * 1000, now: from })
  }, [])

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setClock((old) => ({ ...old, now: Date.now() })), 1000)
    return () => clearInterval(timer)
  }, [running])

  return { secondsLeft: Math.max(0, Math.ceil((until - now) / 1000)), until, start }
}

/** Untuk region alert: jam, bukan sisa waktu, karena teks yang berubah dibacakan ulang. */
export const formatUntil = (until: number) =>
  new Date(until).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })

/** 899 → "14:59". */
export function formatCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
