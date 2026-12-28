// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { advance, weekdayOf, type Achievements } from './streak'

interface Case {
  name: string
  today: string
  from: string
  days: string
  streak: number
  longest_streak: number
  week: Achievements['week']
}
const { cases } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../testdata/streaks.json'), 'utf8'),
) as { cases: Case[] }

const plus = (day: string, count: number) =>
  new Date(Date.parse(day) + count * 86_400_000).toISOString().slice(0, 10)

/** What the server says to somebody who has never read. */
const nothing = (today: string): Achievements => ({
  today,
  goal: 20,
  pages_today: 0,
  goal_celebrated: false,
  streak: 0,
  longest_streak: 0,
  week: ['none', 'none', 'none', 'none', 'none', 'none', 'none'],
  badges: [],
  next_badge: null,
  series: null,
  finished: null,
})
const readDays = ({ from, days }: Case) =>
  [...days].flatMap((day, index) => (day === 'x' ? [plus(from, index)] : []))
const pages = (days: string[]) => new Map(days.map((day) => [day, 3]))

it('knows the day of the week', () => {
  expect(['2026-12-21', '2026-12-27', '2028-02-29'].map(weekdayOf)).toEqual([0, 6, 1])
})

describe('the cases that the server is tested with', () => {
  it.each(cases)('$name', (item) => {
    const { today, streak, longest_streak, week } = item
    const start = nothing(item.from < today ? item.from : today)
    expect(advance(start, today, pages(readDays(item)))).toMatchObject({
      streak,
      longest_streak,
      week,
    })
  })

  // Online until some day, then offline: the answer of that day is enough to go on.
  it.each(cases)('$name, going on from every day before', (item) => {
    const { today, streak, longest_streak, week } = item
    const days = readDays(item)
    for (let asked = item.from; asked < today; asked = plus(asked, 1)) {
      const before = days.filter((day) => day <= asked)
      const answer = advance(nothing(item.from), asked, pages(before))
      const kept = JSON.parse(JSON.stringify(answer)) as Achievements
      const later = pages(days.filter((day) => day > asked))
      expect(advance(kept, today, later), asked).toMatchObject({
        streak,
        longest_streak,
        week,
      })
    }
  })
})

it('adds the pages of today, and starts from zero on another day', () => {
  const answer = {
    ...nothing('2026-12-26'),
    pages_today: 12,
    goal_celebrated: true,
    streak: 1,
  }
  expect(advance(answer, '2026-12-26')).toBe(answer)
  const unsent = new Map([['2026-12-26', 5]])
  expect(advance(answer, '2026-12-26', unsent)).toMatchObject({
    pages_today: 17,
    goal_celebrated: true,
  })
  expect(advance(answer, '2026-12-27', unsent)).toMatchObject({
    pages_today: 0,
    goal_celebrated: false,
  })
})

it('leaves an answer for a later day as it is, after a flight to the west', () => {
  const answer = nothing('2026-12-26')
  expect(advance(answer, '2026-12-25')).toBe(answer)
})

describe('the badges for a streak', () => {
  const badge = (id: string, target: number | null, current = 0, earned_on: string | null = null) =>
    ({ id, target, current, earned_on }) as Achievements['badges'][number]
  // Saturday 26 December, after 6 days.
  const answer = (): Achievements => ({
    ...advance(
      nothing('2026-12-21'),
      '2026-12-26',
      pages(['21', '22', '23', '24', '25', '26'].map((day) => `2026-12-${day}`)),
    ),
    badges: [
      badge('first_book', 1, 1, '2026-12-01'),
      badge('streak_7', 7, 6),
      badge('pages_1000', 1000, 500),
      badge('series', null),
      badge('streak_30', 30, 6),
    ],
    next_badge: 'streak_7',
  })

  it('start again with a streak that ended', () => {
    const later = advance(answer(), '2027-01-20')
    expect(later.streak).toBe(0)
    expect(later.badges.map(({ current }) => current)).toEqual([1, 0, 500, 0, 0])
    expect(later.next_badge).toBe('pages_1000')
  })

  it('are earned on the day that the streak was long enough', () => {
    const later = advance(answer(), '2026-12-28', pages(['2026-12-27', '2026-12-28']))
    expect(later.badges[1]).toMatchObject({ earned_on: '2026-12-27', current: 7 })
    expect(later.badges[4]).toMatchObject({ earned_on: null, current: 8 })
    expect(later.next_badge).toBe('pages_1000')
  })

  it('leave nothing to come when all are earned', () => {
    const all = { ...answer(), badges: [badge('streak_7', 7, 7, '2026-12-01')] }
    expect(advance(all, '2026-12-27').next_badge).toBeNull()
  })
})
