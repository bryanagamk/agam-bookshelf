/** Smaller differences are the way of the answer, and the `Date` header has whole seconds. */
const TOLERANCE = 5000

let offset = 0

/** Learns from an answer how far the clock of this device is off. */
export function readServerClock(response: Response): void {
  const time = Date.parse(response.headers.get('Date') ?? '')
  if (Number.isNaN(time)) return
  const difference = time - Date.now()
  offset = Math.abs(difference) > TOLERANCE ? difference : 0
}

/** Positions of several devices are compared by time, so they must use the same clock. */
export const serverNow = (): number => Date.now() + offset
