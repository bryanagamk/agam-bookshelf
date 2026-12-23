/** How long a tab that was closed or crashed can keep the others waiting. */
const LEASE_MS = 90_000
const RENEW_MS = 20_000
const POLL_MS = 100
/** Until another tab that wrote at the same moment is visible here. */
const SETTLE_MS = 50

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Runs one operation of this name at a time, in all tabs of this browser. With Web Locks where the
 * browser has them; they are missing without HTTPS, and there a note in localStorage does it.
 */
export function exclusive<T>(name: string, run: () => Promise<T>): Promise<T> {
  const key = `agam.lock.${name}`
  // The types say it is always there.
  const locks = navigator.locks as LockManager | undefined
  return locks ? (locks.request(key, run) as Promise<T>) : withLease(key, run)
}

async function withLease<T>(key: string, run: () => Promise<T>): Promise<T> {
  const owner = Math.random().toString(36).slice(2)
  const read = (): { owner?: string; until?: number } => {
    try {
      return (JSON.parse(localStorage.getItem(key) ?? '{}') as object | null) ?? {}
    } catch {
      return {}
    }
  }
  const take = () =>
    localStorage.setItem(key, JSON.stringify({ owner, until: Date.now() + LEASE_MS }))
  try {
    for (;;) {
      if ((read().until ?? 0) > Date.now()) {
        await sleep(POLL_MS)
        continue
      }
      take()
      await sleep(SETTLE_MS)
      if (read().owner === owner) break
    }
  } catch {
    return run() // no storage: then the tabs share nothing that could be sent twice either
  }
  const renewal = setInterval(() => {
    try {
      take()
    } catch {
      // Full by now; the lease simply ends earlier.
    }
  }, RENEW_MS)
  // A closed tab leaves nothing behind; only a crash makes the others wait for the end of the lease.
  const release = () => {
    if (read().owner === owner) localStorage.removeItem(key)
  }
  window.addEventListener('pagehide', release)
  try {
    return await run()
  } finally {
    clearInterval(renewal)
    window.removeEventListener('pagehide', release)
    release()
  }
}
