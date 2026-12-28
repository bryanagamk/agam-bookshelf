import type { components } from '@/api/schema'

export type Achievements = components['schemas']['Achievements']

const DAY_MS = 86_400_000

/** Hari sejak 1970-01-01, yang jatuh pada hari Kamis. */
const dayNumber = (day: string) => Date.parse(day) / DAY_MS
const monday = (day: number) => day - ((day + 3) % 7)

/** Letak `day` di minggunya, dari Senin = 0. */
export function weekdayOf(day: string): number {
  const number = dayNumber(day)
  return number - monday(number)
}

/** Rentang yang berakhir di satu hari; `after` = bagiannya setelah hari bolos terakhir. */
interface Span {
  read: number
  start: number
  readAfter: number
  startAfter: number
  missed: number
}

function addMissed(span: Span, from: number, to: number): Span {
  const next = { ...span }
  for (let day = from + 1; day < to && next.read > 0; day++) {
    if (monday(day) === monday(next.missed)) {
      next.read = next.readAfter
      next.start = next.startAfter
    }
    next.readAfter = 0
    next.missed = day
  }
  return next
}

/**
 * Runtutan dan minggu ini dari hari-hari membaca (urut naik). Aturannya di §5.4
 * docs/rancangan-pencapaian.md, sama dengan `computeStreaks` di internal/achievement/streak.go;
 * keduanya diuji dengan testdata/streaks.json.
 */
function streaks(days: readonly number[], today: number) {
  let current = 0
  let start = 0
  let longest = 0
  let span: Span = {
    read: 0,
    start: 0,
    readAfter: 0,
    startAfter: 0,
    missed: -Infinity,
  }
  let last = today
  const keepBetter = ({ read, start: from }: Span) => {
    if (read > current) [current, start] = [read, from]
  }
  days.forEach((day, index) => {
    // Hari setelah hari ini tercatat lebih ke timur; runtutannya berlanjut sampai sana.
    if (day > today && (index === 0 || last <= today)) keepBetter(addMissed(span, last, today))
    span = addMissed(span, last, day)
    if (span.read === 0) span.start = day
    if (span.readAfter === 0) span.startAfter = day
    span.read++
    span.readAfter++
    last = day
    longest = Math.max(longest, span.read)
    if (day > today) keepBetter(span)
  })
  if (last <= today) keepBetter(addMissed(span, last, today))
  const week = Array.from({ length: 7 }, (_, index): Achievements['week'][number] => {
    const day = monday(today) + index
    if (days.includes(day)) return 'read'
    return current > 0 && start < day && day < today ? 'rest' : 'none'
  })
  return { current, longest, week }
}

/**
 * Hari-hari yang menghasilkan runtutan dan minggu di jawaban itu. Yang sebelum minggu ini bisa saja
 * lain, tetapi itu tidak berpengaruh lagi: jatah libur hanya bergantung pada minggu berjalan.
 */
function daysOf({ today, streak, week }: Achievements): number[] {
  const now = dayNumber(today)
  const first = monday(now)
  const thisWeek = week.flatMap((day, index) => (day === 'read' ? [first + index] : []))
  if (streaks(thisWeek, now).current >= streak) return thisWeek
  const before = streak - thisWeek.length
  return [...Array.from({ length: before }, (_, index) => first - before + index), ...thisWeek]
}

/**
 * Jawaban server terakhir, dimajukan sampai `today`, untuk saat offline (§5.7). `unsent`: banyaknya
 * halaman per tanggal yang dibaca di perangkat ini dan belum terkirim. Lencana tidak ikut dihitung.
 */
export function advance(
  answer: Achievements,
  today: string,
  unsent: ReadonlyMap<string, number> = new Map(),
): Achievements {
  if (today < answer.today || (today === answer.today && unsent.size === 0)) return answer
  const days = new Set([...daysOf(answer), ...[...unsent.keys()].map(dayNumber)])
  const { current, longest, week } = streaks(
    [...days].sort((a, b) => a - b),
    dayNumber(today),
  )
  const isSameDay = today === answer.today
  return {
    ...answer,
    today,
    pages_today: (isSameDay ? answer.pages_today : 0) + (unsent.get(today) ?? 0),
    goal_celebrated: isSameDay && answer.goal_celebrated,
    streak: current,
    longest_streak: Math.max(answer.longest_streak, longest),
    week,
  }
}
