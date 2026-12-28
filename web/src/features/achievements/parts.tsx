import { Check, Flame, Minus } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import './ring.css'
import { weekdayOf, type Achievements } from './streak'
import { badgeProgress, badgeWords, type Badge } from './words'

/** Lingkaran yang terisi; isinya di tengah. Ukurannya dari `className`. */
export function Ring({
  value,
  label,
  stroke,
  className,
  children,
}: {
  /** 0 sampai 1. */
  value: number
  /** Kosong bila tulisan di sebelahnya sudah mengatakannya. */
  label?: string
  /** Dari lebar 100. */
  stroke: number
  className?: string
  children: ReactNode
}) {
  const circle = {
    cx: 50,
    cy: 50,
    r: 50 - stroke / 2,
    fill: 'none',
    strokeWidth: stroke,
  }
  return (
    <span
      role={label && 'img'}
      aria-label={label}
      aria-hidden={!label || undefined}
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

export function GoalRing({ data: { pages_today: pages, goal } }: { data: Achievements }) {
  return (
    <Ring value={pages / goal} stroke={10} className="size-16">
      {pages >= goal ? (
        <Check className="size-7 text-primary" strokeWidth={3} />
      ) : (
        <span className="text-2xl font-bold tabular-nums">{pages}</span>
      )}
    </Ring>
  )
}

const DAYS = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu']

export function Week({
  data: { week, today },
  className,
}: {
  data: Achievements
  className?: string
}) {
  const now = weekdayOf(today)
  return (
    <ol aria-label="Minggu ini" className={cn('@container grid grid-cols-7 gap-x-0.5', className)}>
      {week.map((state, index) => {
        const isToday = index === now
        return (
          <li key={index} className="grid min-w-0 justify-items-center gap-1.5">
            <span
              className={cn(
                // Dengan huruf besar di layar sempit, tujuh lingkaran tidak muat pada ukuran penuhnya.
                'grid aspect-square w-full max-w-7 place-items-center rounded-full',
                state === 'read' && 'bg-primary text-primary-foreground',
                state === 'rest' && 'bg-primary-soft text-primary-soft-foreground',
                state === 'none' && (isToday ? 'border-2 border-primary' : 'bg-secondary'),
              )}
            >
              {state === 'read' && <Check aria-hidden className="size-4" strokeWidth={3} />}
              {state === 'rest' && <Minus aria-hidden className="size-4" strokeWidth={3} />}
            </span>
            <span
              aria-hidden
              className={cn(
                'text-xs text-muted-foreground',
                isToday && 'font-bold text-foreground',
              )}
            >
              {DAYS[index]![0]}
              <span className="@max-[13rem]:hidden">{DAYS[index]!.slice(1, 3)}</span>
            </span>
            <span className="sr-only">
              {DAYS[index]}
              {state === 'read' && ', membaca'}
              {state === 'rest' && ', libur, runtutan tetap jalan'}
              {state === 'none' && index < now && ', tidak membaca'}
              {state === 'none' && isToday && ', hari ini, belum membaca'}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function Streak({
  data: { streak, week },
  className,
}: {
  data: Achievements
  className?: string
}) {
  const rested = week.includes('rest')
  return (
    <p className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-sm', className)}>
      <Flame
        aria-hidden
        className={cn(
          'size-5 shrink-0',
          streak > 0 ? 'fill-highlight-yellow text-primary' : 'text-muted-foreground',
        )}
      />
      {streak > 0 ? (
        <>
          <span className="font-semibold">Runtut {streak} hari</span>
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
export function BadgeStamp({ badge, className }: { badge: Badge; className?: string }) {
  const { value, unit } = badgeWords(badge.id)
  const isEarned = badge.earned_on !== null
  return (
    <span className={cn('@container block shrink-0', className)}>
      <Ring
        value={badgeProgress(badge)}
        label={isEarned ? 'Sudah didapat' : 'Belum didapat'}
        stroke={6}
        className="aspect-square w-full"
      >
        <span
          className={cn(
            'grid size-[80cqw] place-content-center justify-items-center rounded-full',
            isEarned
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
