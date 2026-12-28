import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef } from 'react'
import { refreshAchievements } from '@/features/achievements/queries'
import { waitingReads } from '@/lib/read-pages'
import { addRead } from '@/lib/read-queue'
import { isSignedIn } from '../progress/send'
import { localDay } from '../progress/serverClock'
import { PageTimer } from './pageTimer'
import { sendReads, sendReadsNow } from './send'

const SIGNS = ['pointerdown', 'pointermove', 'touchmove', 'wheel', 'keydown'] as const

/**
 * Records which pages of the open book are read; pass the results to `PdfReader`. While reading they
 * are sent by features/offline/sync.ts, once a minute.
 */
export function useReadingRecord(userId: number, bookId: number) {
  const client = useQueryClient()
  const timer = useRef<PageTimer | null>(null)
  const shown = useRef<readonly number[]>([])

  useEffect(() => {
    const current = new PageTimer({
      day: localDay,
      onRead: (day, page) => addRead(userId, { day, book: bookId, pages: [page] }, localDay()),
    })
    timer.current = current
    current.show(shown.current)

    let pointer = ''
    const onSign = (event: Event) => {
      if (event.type === 'pointermove') {
        // Browsers also report a mouse that lies still when the page moves underneath.
        const { screenX, screenY } = event as PointerEvent
        const at = `${screenX},${screenY}`
        if (at === pointer) return
        pointer = at
      }
      current.active()
    }
    for (const sign of SIGNS)
      window.addEventListener(sign, onSign, { passive: true, capture: true })

    let handingOver = false
    const refresh = (isSent: boolean) => {
      if (isSent && isSignedIn(client, userId)) refreshAchievements(client)
    }
    const onVisibility = (event: Event) => {
      if (event.type !== 'pagehide' && document.visibilityState === 'visible')
        return current.resume()
      current.pause()
      if (handingOver || waitingReads(userId).length === 0) return
      handingOver = true
      void sendReadsNow(client, userId)
        .finally(() => (handingOver = false))
        .then(refresh)
    }
    if (document.visibilityState === 'hidden') current.pause()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onVisibility)
    window.addEventListener('pageshow', onVisibility)

    return () => {
      for (const sign of SIGNS) window.removeEventListener(sign, onSign, { capture: true })
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onVisibility)
      window.removeEventListener('pageshow', onVisibility)
      timer.current = null
      current.pause()
      void sendReads(client, userId).then(refresh)
    }
  }, [client, userId, bookId])

  const onPagesShown = useCallback((pages: readonly number[]) => {
    shown.current = pages
    timer.current?.show(pages)
  }, [])
  const onUserScroll = useCallback(() => timer.current?.active(), [])
  return { onPagesShown, onUserScroll }
}
