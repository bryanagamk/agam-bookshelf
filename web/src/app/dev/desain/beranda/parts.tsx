import { Check, ChevronRight, Flame, Minus } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { cn } from '@/lib/utils'
import type { Book } from '@/features/book/book'
import { goalHint, NEXT_BADGE, paths, type Badge, type Reading } from './data'
import './pencapaian.css'

export const H2 = 'text-xl font-bold tracking-tight'

/** Lingkaran yang terisi; isinya di tengah. Ukurannya dari `className`. */
export function Ring({
  value,
  label,
  stroke = 9,
  className,
  children,
}: {
  /** 0 sampai 1. */
  value: number
  label: string
  /** Dari lebar 100. */
  stroke?: number
  className?: string
  children?: ReactNode
}) {
  const circle = { cx: 50, cy: 50, r: 50 - stroke / 2, fill: 'none', strokeWidth: stroke }
  return (
    <span
      role="img"
      aria-label={label}
      className={cn('relative grid shrink-0 place-items-center', className)}
    >
      <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 size-full -rotate-90">
        <circle {...circle} className="stroke-track" />
        {value > 0 && (
          <circle
            {...circle}
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - Math.min(1, value)}
            strokeLinecap="round"
            className="agam-ring stroke-primary transition-[stroke-dashoffset] duration-500 motion-reduce:transition-none"
          />
        )}
      </svg>
      <span aria-hidden className="relative grid justify-items-center leading-none">
        {children}
      </span>
    </span>
  )
}

export function GoalRing({
  reading: { pages, goal },
  className,
  big = false,
}: {
  reading: Reading
  className?: string
  big?: boolean
}) {
  return (
    <Ring
      value={pages / goal}
      label={`${pages} dari ${goal} halaman hari ini`}
      stroke={big ? 7 : 10}
      className={className}
    >
      {big ? (
        <>
          <span className="text-5xl font-bold tracking-tight tabular-nums">{pages}</span>
          <span className="mt-2 text-sm text-muted-foreground">dari {goal} halaman</span>
        </>
      ) : pages >= goal ? (
        <Check className="size-7 text-primary" strokeWidth={3} />
      ) : (
        <span className="text-2xl font-bold tabular-nums">{pages}</span>
      )}
    </Ring>
  )
}

const DAYS = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu']
const DAY_STATES = {
  read: 'membaca',
  rest: 'libur, runtutan tetap jalan',
  today: 'hari ini, belum membaca',
  ahead: '',
}

export function Week({ reading: { week, today }, className }: { reading: Reading; className?: string }) {
  return (
    <ol aria-label="Minggu ini" className={cn('grid grid-cols-7', className)}>
      {week.map((state, index) => (
        <li key={index} className="grid justify-items-center gap-1.5">
          <span
            className={cn(
              'grid size-7 place-items-center rounded-full',
              state === 'read' && 'bg-primary text-primary-foreground',
              state === 'rest' && 'bg-primary-soft text-primary-soft-foreground',
              state === 'today' && 'border-2 border-primary',
              state === 'ahead' && 'bg-secondary',
            )}
          >
            {state === 'read' && <Check aria-hidden className="size-4" strokeWidth={3} />}
            {state === 'rest' && <Minus aria-hidden className="size-4" strokeWidth={3} />}
          </span>
          <span
            aria-hidden
            className={cn(
              'text-xs text-muted-foreground',
              index === today && 'font-bold text-foreground',
            )}
          >
            {DAYS[index]!.slice(0, 3)}
          </span>
          <span className="sr-only">
            {DAYS[index]} {DAY_STATES[state]}
          </span>
        </li>
      ))}
    </ol>
  )
}

export function Streak({ reading, className }: { reading: Reading; className?: string }) {
  const rested = reading.week.includes('rest')
  return (
    <p className={cn('flex items-center gap-2 text-sm whitespace-nowrap', className)}>
      <Flame
        aria-hidden
        className={cn(
          'size-5 shrink-0',
          reading.streak > 0 ? 'fill-highlight-yellow text-primary' : 'text-muted-foreground',
        )}
      />
      {reading.streak > 0 ? (
        <>
          <span className="font-semibold">Runtut {reading.streak} hari</span>
          <span className="ml-auto text-right text-muted-foreground">
            {rested ? 'Libur 1 hari' : 'Boleh libur 1 hari'}
            {rested && <span className="max-[22rem]:hidden">, tetap aman</span>}
          </span>
        </>
      ) : (
        <span className="font-semibold">Mulai runtutan hari ini</span>
      )}
    </p>
  )
}

/** Lencana seperti cap perpustakaan. Garis luarnya sekaligus menunjukkan sisanya. */
export function BadgeStamp({
  badge: { value, unit, name, progress },
  className,
}: {
  badge: Badge
  className?: string
}) {
  const earned = progress >= 1
  return (
    <span className={cn('@container block shrink-0', className)}>
      <Ring
        value={progress}
        label={`${name}, ${earned ? 'sudah didapat' : 'belum didapat'}`}
        stroke={6}
        className="aspect-square w-full"
      >
        <span
          className={cn(
            'grid size-[80cqw] place-content-center justify-items-center rounded-full',
            earned
              ? 'bg-primary text-primary-foreground outline-1 -outline-offset-[4cqw] outline-primary-foreground/60 outline-dashed'
              : 'text-muted-foreground',
          )}
        >
          <span
            className={cn(
              'font-extrabold tracking-tight',
              value.length > 3 ? 'text-[22cqw]' : 'text-[32cqw]',
            )}
          >
            {value}
          </span>
          <span className="mt-[2cqw] text-[max(11cqw,0.5rem)] font-semibold @max-[4rem]:hidden">
            {unit}
          </span>
        </span>
      </Ring>
    </span>
  )
}

/** Seluruh kartu membuka halaman Pencapaian. */
export function TodayCard({
  reading,
  book,
  badge = NEXT_BADGE,
  hint = goalHint(reading, book),
  className,
}: {
  reading: Reading
  book?: Book
  badge?: Badge
  hint?: string
  className?: string
}) {
  const { pages, goal } = reading
  return (
    <section
      aria-labelledby="hari-ini"
      className={cn(
        'relative rounded-2xl border bg-card p-4 transition-colors has-[a:hover]:bg-accent',
        className,
      )}
    >
      <div className="flex items-center gap-4">
        <GoalRing reading={reading} className="size-16" />
        <div className="min-w-0 flex-1">
          <h2 id="hari-ini" className="leading-snug font-semibold">
            <Link to={paths.achievements} className="after:absolute after:inset-0 after:rounded-2xl">
              {pages >= goal ? 'Target hari ini tercapai' : `${pages} dari ${goal} halaman hari ini`}
              <span className="sr-only">, lihat pencapaian</span>
            </Link>
          </h2>
          <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{hint}</p>
        </div>
        <ChevronRight aria-hidden className="size-5 shrink-0 self-start text-muted-foreground" />
      </div>
      <Streak reading={reading} className="mt-4 border-t pt-3.5" />
      <Week reading={reading} className="mt-3" />
      <div className="mt-4 flex items-center gap-3 border-t pt-3.5 text-sm">
        <BadgeStamp badge={badge} className="w-9" />
        <p className="min-w-0 flex-1">
          <span className="block text-muted-foreground">Lencana berikutnya</span>
          <span className="block font-semibold">{badge.name}</span>
        </p>
        <p className="shrink-0 text-right font-medium">{badge.detail}</p>
      </div>
    </section>
  )
}

const INKS = ['yellow', 'green', 'blue', 'red']

/** Coretan stabilo dengan empat warna sorotan di reader. */
export function Burst({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('relative grid place-items-center', className)}>
      <svg
        viewBox="-100 -100 200 200"
        aria-hidden
        className="agam-burst pointer-events-none absolute inset-0 size-full"
      >
        {Array.from({ length: 20 }, (_, index) => (
          <path
            key={index}
            pathLength={1}
            d={index % 2 ? 'M0-72v-10' : 'M0-72v-21'}
            stroke={`var(--highlight-${INKS[index % 4]})`}
            strokeWidth="6"
            transform={`rotate(${index * 18})`}
          />
        ))}
      </svg>
      {children}
    </div>
  )
}
