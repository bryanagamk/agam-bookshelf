import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BackLink } from '@/components/BackLink'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Surface } from './Celebration'
import { BADGES, CURRENT, goalHint, NEXT_BADGE, NEXT_IN_SERIES, paths, READING } from './data'
import { BadgeStamp, GoalRing, H2, Streak, Week } from './parts'

const GOALS = [5, 10, 20, 30, 50]

/** `?ubah` langsung membuka pengubahan target. */
export function Component() {
  const [editing, setEditing] = useState(useSearchParams()[0].has('ubah'))
  const [goal, setGoal] = useState(READING.goal)
  const reading = { ...READING, goal }
  return (
    <>
      <div className="mb-2">
        <BackLink to={paths.home}>Beranda</BackLink>
      </div>
      <PageHeader title="Pencapaian" />
      <div className="grid gap-x-14 gap-y-9 lg:grid-cols-[22rem_minmax(0,1fr)] lg:items-start">
        <div className="grid gap-4">
          <section aria-labelledby="target" className="rounded-2xl border bg-card p-4">
            <div className="flex items-center gap-4">
              <GoalRing reading={reading} className="size-16" />
              <div className="min-w-0 flex-1">
                <h2 id="target" className="leading-snug font-semibold">
                  {reading.pages >= goal
                    ? 'Target hari ini tercapai'
                    : `${reading.pages} dari ${goal} halaman hari ini`}
                </h2>
                <p className="mt-0.5 text-sm text-pretty text-muted-foreground">
                  {goalHint(reading, CURRENT)}
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              className="mt-4 w-full rounded-full"
              onClick={() => setEditing(true)}
            >
              Ubah target harian
            </Button>
          </section>
          <section aria-label="Runtutan" className="rounded-2xl border bg-card p-4">
            <Streak reading={reading} />
            <Week reading={reading} className="mt-3.5" />
            <p className="mt-4 text-sm text-muted-foreground">
              Terpanjang {reading.longest} hari. Libur satu hari dalam seminggu tidak memutus
              runtutan.
            </p>
          </section>
        </div>

        <section aria-labelledby="lencana">
          <h2 id="lencana" className={H2}>
            Lencana
          </h2>
          <div className="mt-4 flex items-center gap-4 rounded-2xl border bg-card p-4">
            <BadgeStamp badge={NEXT_BADGE} className="w-18 max-[22rem]:w-14" />
            <div className="min-w-0 flex-1">
              <p className="text-sm text-muted-foreground">Berikutnya</p>
              <h3 className="leading-snug font-semibold">{NEXT_BADGE.name}</h3>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Tinggal {NEXT_IN_SERIES.title}.
              </p>
            </div>
            <Button asChild className="rounded-full px-4">
              <Link to={paths.reader} aria-label={`Mulai ${NEXT_IN_SERIES.title}`}>
                Mulai
              </Link>
            </Button>
          </div>
          <ul className="mt-7 grid grid-cols-3 gap-x-4 gap-y-7 sm:gap-x-8">
            {BADGES.map((badge) => (
              <li key={badge.id} className="grid justify-items-center text-center">
                <BadgeStamp badge={badge} className="w-full max-w-28" />
                <span className="mt-2.5 text-sm leading-snug font-semibold">{badge.name}</span>
                <span className="mt-0.5 text-[0.8125rem] text-muted-foreground">
                  {badge.detail}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <Surface title="Target harian" open={editing} onClose={() => setEditing(false)}>
        <GoalForm
          goal={goal}
          onSave={(next) => {
            setGoal(next)
            setEditing(false)
          }}
        />
      </Surface>
    </>
  )
}

function GoalForm({ goal, onSave }: { goal: number; onSave: (goal: number) => void }) {
  const [chosen, setChosen] = useState(goal)
  const days = Math.ceil((CURRENT.page_count - CURRENT.progress!.page) / chosen)
  return (
    <>
      <p id="halaman" className="text-sm text-muted-foreground">
        Halaman per hari
      </p>
      <ToggleGroup
        type="single"
        spacing={2}
        aria-labelledby="halaman"
        className="mt-3 grid w-full grid-cols-5"
        value={String(chosen)}
        onValueChange={(next) => next && setChosen(Number(next))}
      >
        {GOALS.map((value) => (
          <ToggleGroupItem
            key={value}
            value={String(value)}
            className="h-14 w-full rounded-2xl bg-secondary text-lg font-semibold tabular-nums data-[state=on]:bg-foreground data-[state=on]:text-background dense:h-14"
          >
            {value}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <p role="status" className="mt-4 text-pretty">
        Dengan {chosen} halaman sehari, <strong className="font-semibold">{CURRENT.title}</strong>{' '}
        selesai dalam {days} hari.
      </p>
      <Button size="lg" className="mt-5 w-full rounded-full" onClick={() => onSave(chosen)}>
        Simpan target
      </Button>
    </>
  )
}
