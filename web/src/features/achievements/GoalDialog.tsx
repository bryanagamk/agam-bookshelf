import { useState, type ReactNode, type SubmitEvent } from 'react'
import { errorMessage } from '@/api/errors'
import { BottomSheet } from '@/components/BottomSheet'
import { FormError } from '@/components/FormError'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { Book } from '@/features/book/book'
import { useIsMobile } from '@/lib/use-media-query'
import { useSaveGoal, type Goal } from './queries'
import type { Achievements } from './streak'

const GOALS: Goal[] = [5, 10, 20, 30, 50]
const TITLE = 'Target harian'

/** Sheet bawah di ponsel, dialog di layar lebar. */
export default function GoalDialog({
  data,
  book,
  open,
  onClose,
}: {
  data: Achievements
  /** Yang sedang dibaca. */
  book?: Book
  open: boolean
  onClose: () => void
}) {
  const save = useSaveGoal(data)
  function close() {
    if (save.isPending) return
    save.reset()
    onClose()
  }
  const form = (
    <GoalForm
      goal={data.goal}
      book={book}
      isPending={save.isPending}
      error={save.isError && errorMessage(save.error)}
      onSave={(goal) => (goal === data.goal ? close() : save.mutate(goal, { onSuccess: onClose }))}
    />
  )
  const surface = { open, onClose: close, children: form }
  return useIsMobile() ? <GoalSheet {...surface} /> : <GoalWindow {...surface} />
}

interface SurfaceProps {
  open: boolean
  onClose: () => void
  children: ReactNode
}

const GoalSheet = ({ open, onClose, children }: SurfaceProps) => (
  <BottomSheet title={TITLE} open={open} onClose={onClose}>
    <div className="overflow-y-auto px-5 pt-1 pb-6">{children}</div>
  </BottomSheet>
)

const GoalWindow = ({ open, onClose, children }: SurfaceProps) => (
  <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
    <DialogContent aria-describedby={undefined} className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{TITLE}</DialogTitle>
      </DialogHeader>
      <DialogBody>{children}</DialogBody>
    </DialogContent>
  </Dialog>
)

function GoalForm({
  goal,
  book,
  isPending,
  error,
  onSave,
}: {
  goal: Goal
  book?: Book
  isPending: boolean
  error: string | false
  onSave: (goal: Goal) => void
}) {
  const [chosen, setChosen] = useState(goal)
  const left = book?.progress ? book.page_count - book.progress.page : 0
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isPending) onSave(chosen)
  }
  return (
    <form onSubmit={submit}>
      <p id="halaman-per-hari" className="text-sm text-muted-foreground">
        Halaman per hari
      </p>
      <ToggleGroup
        type="single"
        spacing={2}
        aria-labelledby="halaman-per-hari"
        className="mt-3 grid w-full grid-cols-5"
        value={String(chosen)}
        onValueChange={(next) => next && setChosen(Number(next) as Goal)}
      >
        {GOALS.map((value) => (
          <ToggleGroupItem
            key={value}
            value={String(value)}
            data-autofocus={value === goal ? '' : undefined}
            className="h-14 w-full rounded-2xl bg-secondary text-lg font-semibold tabular-nums data-[state=on]:bg-foreground data-[state=on]:text-background dense:h-14"
          >
            {value}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {book && left > 0 && (
        <p role="status" className="mt-4 text-pretty wrap-anywhere">
          Dengan {chosen} halaman sehari, <strong className="font-semibold">{book.title}</strong>{' '}
          selesai dalam {Math.ceil(left / chosen)} hari.
        </p>
      )}
      <div className="mt-4 empty:hidden">{error && <FormError>{error}</FormError>}</div>
      <Button type="submit" size="lg" loading={isPending} className="mt-5 w-full rounded-full">
        Simpan target
      </Button>
    </form>
  )
}
