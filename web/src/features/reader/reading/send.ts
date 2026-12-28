import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { api, unwrap } from '@/api/client'
import { ApiError } from '@/api/errors'
import { sendCelebrated } from '@/features/achievements/celebrated'
import { exclusive } from '@/features/annotations/data/exclusive'
import { waitingReads, type ReadPages } from '@/lib/read-pages'
import { dropWaiting, markSent, moveToToday } from '@/lib/read-queue'
import { isRefused } from '../progress/deliver'
import { isSignedIn, timed } from '../progress/send'
import { localDay } from '../progress/serverClock'

/** Limits of the server. */
const MAX_PAGES = 500
const MAX_DAYS_AGO = 90
/** A server that does not know the address yet is only replaced by a deploy. */
const OLD_SERVER_WAIT = 60 * 60_000
/** A request without an answer must not hold up the other tabs, nor what is sent after it. */
const TIMEOUT = 30_000

let oldServerAt = -Infinity

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000

/**
 * Sends the pages that wait on this device; true when the server took any. Sending a page twice
 * changes nothing there, so a lost answer does no harm. What was celebrated here goes along: other
 * devices need not wait for the next visit to the first page.
 */
export async function sendReads(client: QueryClient, user: number): Promise<boolean> {
  const marks = sendCelebrated(client, user)
  const isAnySent =
    waitingReads(user).length > 0 &&
    (await exclusive(`read.${user}`, () => sendReadsNow(client, user)))
  await marks
  return isAnySent
}

/** Without waiting for other tabs: the page may be about to close. */
export async function sendReadsNow(client: QueryClient, user: number): Promise<boolean> {
  if (!onlineManager.isOnline()) return false
  const since = Date.now() - oldServerAt
  if (since >= 0 && since < OLD_SERVER_WAIT) return false
  let isAnySent = false
  const queue = waitingReads(user)
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { day, book } = next
    if (next.pages.length > MAX_PAGES) queue.unshift({ ...next, pages: next.pages.slice(MAX_PAGES) })
    const part = { day, book, pages: next.pages.slice(0, MAX_PAGES) }
    if (!isSignedIn(client, user)) break
    try {
      await post(part)
      oldServerAt = -Infinity
      markSent(user, part, localDay())
      isAnySent = true
    } catch (error) {
      const verdict = judge(error, part)
      if (verdict === 'stop') break
      if (verdict === 'drop') dropWaiting(user, part, localDay())
      if (verdict === 'today') {
        moveToToday(user, day, localDay())
        // Once: today is never in the future for the server.
        queue.splice(0, Infinity, ...waitingReads(user))
      }
    }
  }
  return isAnySent
}

const post = ({ day, book, pages }: ReadPages) =>
  unwrap(
    timed(
      api.POST('/api/reading', {
        body: { day, book_id: book, pages },
        // Goes on when the page is closed.
        keepalive: true,
        signal: AbortSignal.timeout(TIMEOUT),
      }),
    ),
  )

/** `keep`: this one waits, but the others may go. See §3.5 of the design. */
function judge(error: unknown, { day }: ReadPages): 'stop' | 'keep' | 'drop' | 'today' {
  if (!(error instanceof ApiError)) return 'stop'
  if (error.status === 404) {
    oldServerAt = Date.now()
    return 'stop'
  }
  // Perhaps only about this book.
  if (error.status === 500) return 'keep'
  if (!isRefused(error)) return 'stop'
  const fields = error.details?.fields
  if (!(typeof fields === 'object' && fields && 'day' in fields)) return 'drop'
  // By now the answer has told what time it is.
  const today = localDay()
  if (day > today) return 'today'
  // Otherwise it has not, as after a slow answer: the next one may.
  return daysBetween(day, today) >= MAX_DAYS_AGO ? 'drop' : 'keep'
}
