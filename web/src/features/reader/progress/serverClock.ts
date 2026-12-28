/** Smaller differences are the way of the answer, and the `Date` header has whole seconds. */
const TOLERANCE = 5000

const KEY = 'agam.clock'

/** Also known when the app opens without a connection. */
function readOffset(): number {
  try {
    const stored = Number(localStorage.getItem(KEY))
    return Number.isFinite(stored) ? stored : 0
  } catch {
    return 0
  }
}

let offset = readOffset()

/** Learns from the answer to a request sent at `startedAt` how far the clock of this device is off. */
export function readServerClock(response: Response, startedAt: number): void {
  // Written long before it was read, or the device slept meanwhile: says nothing about the clock.
  if (Date.now() - startedAt > TOLERANCE) return
  const time = Date.parse(response.headers.get('Date') ?? '')
  if (Number.isNaN(time)) return
  const difference = time - Date.now()
  const next = Math.abs(difference) > TOLERANCE ? difference : 0
  // Answers come all the time, and the header has whole seconds: only a real change is kept.
  const isChanged = Math.abs(next - offset) > TOLERANCE || (next === 0) !== (offset === 0)
  offset = next
  if (!isChanged) return
  try {
    if (offset === 0) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, String(offset))
  } catch {
    // Without storage it is known for as long as the page is open.
  }
}

/** Positions of several devices are compared by time, so they must use the same clock. */
export const serverNow = (): number => Date.now() + offset

/** The date where the user is now, such as "2026-12-26". */
export function localDay(time = serverNow()): string {
  const now = new Date(time)
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}
