import { readKept } from './kept'
import type { Achievements } from './streak'
import { isKnownBadge } from './words'

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null
/** Yang lebih besar pasti rusak: seratus tahun lebih, dan `advance` menghitung per hari. */
const MAX_DAYS = 40_000
const isCount = (value: unknown, max = Number.MAX_SAFE_INTEGER) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max
const isDay = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00`))

const isBadge = (badge: unknown) =>
  isObject(badge) &&
  typeof badge.id === 'string' &&
  (badge.earned_on === null || isDay(badge.earned_on)) &&
  isCount(badge.current) &&
  (badge.target === null || isCount(badge.target))

const isSeries = (series: unknown) =>
  isObject(series) &&
  isObject(series.next_book) &&
  isCount(series.next_book.id) &&
  typeof series.next_book.title === 'string'

/** Hanya yang dipakai tampilan. */
const isAnswer = (answer: unknown): answer is Achievements =>
  isObject(answer) &&
  isDay(answer.today) &&
  isCount(answer.goal) &&
  answer.goal !== 0 &&
  isCount(answer.pages_today) &&
  isCount(answer.streak, MAX_DAYS) &&
  isCount(answer.longest_streak, MAX_DAYS) &&
  Array.isArray(answer.week) &&
  answer.week.length === 7 &&
  answer.week.every((day) => ['read', 'rest', 'none'].includes(day as string)) &&
  Array.isArray(answer.badges) &&
  answer.badges.every(isBadge) &&
  (answer.covered === undefined ||
    (isObject(answer.covered) && Object.values(answer.covered).every(isObject))) &&
  (answer.series === null || isSeries(answer.series))

/** Server yang lebih baru bisa mengirim lencana yang belum dikenal aplikasi ini. */
export const withKnownBadges = (answer: Achievements): Achievements => ({
  ...answer,
  badges: answer.badges.filter(({ id }) => isKnownBadge(id)),
})

/** Jawaban terakhir di perangkat ini; `null` bila tidak ada, rusak, atau milik akun lain. */
export function keptAchievements(user: number | undefined): Achievements | null {
  const kept = readKept()
  return kept && kept.user === user && isAnswer(kept.answer) ? withKnownBadges(kept.answer) : null
}
