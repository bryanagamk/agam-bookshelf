import { Hourglass, LogIn, RotateCw, WifiOff } from 'lucide-react'
import { useEffect, useEffectEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { formatCountdown } from '@/features/auth/use-countdown'
import { formatLoaded, percentOf } from './format'
import { useKeepFocus } from './use-keep-focus'
import {
  canCancel,
  isActive,
  type Hold,
  type UploadItem,
  type UploadQueue,
  type UploadSnapshot,
} from './upload-queue'

/** Keadaan seluruh antrean, beserta tindakan untuk semuanya sekaligus. */
export function UploadSummary({ snapshot, queue }: { snapshot: UploadSnapshot; queue: UploadQueue }) {
  const { items, hold } = snapshot
  const count = countResults(items)
  const busy = count.active > 0
  const results = describeResults(count)
  // Yang gagal atau batal tidak ikut, supaya bilahnya tetap bisa penuh.
  const sent = items.filter(({ state }) => state.step !== 'failed' && state.step !== 'cancelled')
  const total = sum(sent.map(({ size }) => size))
  const loaded = sum(sent.map(loadedBytes))
  const progress = `${count.added + count.duplicate} dari ${items.length} selesai`
  const details = busy ? [formatLoaded(loaded, total), ...results] : results.slice(1)

  function clear() {
    queue.clearFinished()
    document.getElementById('main')?.focus({ preventScroll: true })
  }

  return (
    <section {...useKeepFocus<HTMLElement>()} aria-label="Ringkasan" className="mb-2 rounded-2xl bg-secondary p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">
            {busy ? progress : results[0]}
          </h2>
          <p className="text-sm text-muted-foreground tabular-nums empty:hidden">
            {details.join(' · ')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {count.retryable > 1 && (
            <Button className="rounded-full" onClick={() => queue.retryFailed()}>
              <RotateCw aria-hidden />
              Coba lagi {count.retryable} yang gagal
            </Button>
          )}
          {busy ? (
            items.filter(canCancel).length > 1 && (
              <Button variant="outline" className="rounded-full" onClick={() => queue.cancelAll()}>
                Batalkan semua
              </Button>
            )
          ) : (
            <Button variant="outline" className="rounded-full" onClick={clear}>
              Bersihkan daftar
            </Button>
          )}
        </div>
      </div>
      {busy && (
        <>
          <Progress
            value={percentOf(loaded, total)}
            aria-label="Semua unggahan"
            className="mt-4 h-2"
          />
          {hold ? (
            <HoldNotice hold={hold} />
          ) : (
            <p className="mt-3 text-sm">
              Jangan tutup tab ini sampai selesai. Halaman lain di aplikasi boleh dibuka.
            </p>
          )}
        </>
      )}
      <Announcer
        now={hold ? HOLD_TEXT[hold.reason] : busy ? null : results.join(' · ')}
        progress={[progress, ...results].join(' · ')}
      />
    </section>
  )
}

const ANNOUNCE_EVERY_MS = 20_000

/** Untuk pembaca layar: jeda dan hasil akhir langsung, progres hanya sesekali. */
function Announcer({ now, progress }: { now: string | null; progress: string }) {
  const [latest, setLatest] = useState('')
  const update = useEffectEvent(() => setLatest(progress))
  const quiet = now === null
  useEffect(() => {
    if (!quiet) return
    const timer = setInterval(() => update(), ANNOUNCE_EVERY_MS)
    return () => {
      clearInterval(timer)
      setLatest('')
    }
  }, [quiet])
  return (
    <p role="status" className="sr-only">
      {now ?? latest}
    </p>
  )
}

const HOLD_TEXT: Record<Hold['reason'], string> = {
  offline: 'Tidak ada koneksi. Dilanjutkan sendiri setelah tersambung.',
  session: 'Sesi Anda berakhir. Dilanjutkan setelah Anda masuk lagi.',
  limit: 'Server membatasi jumlah unggahan per menit. Dilanjutkan sendiri sebentar lagi.',
}

function HoldNotice({ hold }: { hold: Hold }) {
  const Icon = { offline: WifiOff, session: LogIn, limit: Hourglass }[hold.reason]
  return (
    <p className="mt-3 flex items-start gap-2 text-sm font-medium">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {hold.reason !== 'limit' ? (
          HOLD_TEXT[hold.reason]
        ) : (
          <>
            Server membatasi jumlah unggahan per menit. Dilanjutkan sendiri dalam{' '}
            <TimeLeft until={hold.until} />.
          </>
        )}
      </span>
    </p>
  )
}

function TimeLeft({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((until - now) / 1000))
  return <span className="tabular-nums">{formatCountdown(seconds)}</span>
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

function loadedBytes({ state, size }: UploadItem): number {
  if (state.step === 'uploading' || state.step === 'retrying') return state.loaded
  return state.step === 'waiting' || state.step === 'preparing' ? 0 : size
}

function countResults(items: readonly UploadItem[]) {
  const count = { active: 0, added: 0, duplicate: 0, failed: 0, retryable: 0, cancelled: 0 }
  for (const item of items) {
    const { state } = item
    if (isActive(item)) count.active += 1
    if (state.step === 'done') count[state.duplicate ? 'duplicate' : 'added'] += 1
    if (state.step === 'failed') {
      count.failed += 1
      if (state.retryable) count.retryable += 1
    }
    if (state.step === 'cancelled') count.cancelled += 1
  }
  return count
}

function describeResults(count: ReturnType<typeof countResults>): string[] {
  return [
    count.added > 0 && `${count.added} buku ditambahkan`,
    count.duplicate > 0 && `${count.duplicate} buku sudah ada`,
    count.failed > 0 && `${count.failed} gagal`,
    count.cancelled > 0 && `${count.cancelled} dibatalkan`,
  ].filter((part) => part !== false)
}
