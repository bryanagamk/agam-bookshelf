import { useId, useRef, useState, type SubmitEvent } from 'react'
import { errorMessage } from '@/api/errors'
import { FormError } from '@/components/FormError'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { lengthOf, serverFieldErrors } from '@/features/auth/account-fields'
import { cn } from '@/lib/utils'
import type { Draft } from './drafts'
import { formatCount } from './format'
import { useSaveReview } from './queries'
import { StarInput } from './Stars'

/** Batas dari api/components/schemas/reviews.yaml. */
const COMMENT_MAX = 2000

type Errors = { rating?: string; comment?: string }

/** Ketikannya dipegang induknya, jadi tidak hilang bila formulir ini dipasang ulang. */
export function ReviewForm({
  bookId,
  draft,
  isNew,
  onChange,
  onCancel,
  onSaved,
}: {
  bookId: number
  draft: Draft
  isNew: boolean
  onChange: (draft: Draft) => void
  onCancel: () => void
  onSaved: () => void
}) {
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const save = useSaveReview(bookId, onSaved)
  const [errors, setErrors] = useState<Errors>({})
  const length = lengthOf(draft.comment.trim())
  const tooLong = length > COMMENT_MAX
  const commentError =
    errors.comment ??
    (tooLong ? `Komentar paling panjang ${formatCount(COMMENT_MAX)} karakter.` : undefined)

  function change(next: Partial<Draft>) {
    // Yang diketik setelah dikirim tidak akan ikut tersimpan.
    if (save.isPending) return
    setErrors({})
    onChange({ ...draft, ...next })
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    save.reset()
    if (draft.rating === 0) {
      setErrors({ rating: 'Pilih jumlah bintangnya dulu.' })
      form.current?.querySelector<HTMLInputElement>('input[type=radio]')?.focus()
      return
    }
    if (tooLong) return form.current?.querySelector('textarea')?.focus()
    save.mutate(
      { rating: draft.rating, comment: draft.comment.trim() },
      { onError: (error) => setErrors(serverFieldErrors(error)) },
    )
  }

  return (
    <form
      ref={form}
      noValidate
      aria-label={isNew ? 'Tulis ulasan' : 'Ubah ulasan'}
      onSubmit={submit}
      className="grid gap-4"
    >
      <StarInput
        value={draft.rating}
        onChange={(rating) => change({ rating })}
        error={errors.rating}
      />
      <Field data-invalid={commentError ? true : undefined}>
        <FieldLabel htmlFor={id}>
          Komentar <span className="font-normal text-muted-foreground">(opsional)</span>
        </FieldLabel>
        <Textarea
          id={id}
          value={draft.comment}
          readOnly={save.isPending}
          onChange={(event) => change({ comment: event.target.value })}
          placeholder="Apa yang Anda suka atau tidak suka dari buku ini?"
          aria-invalid={commentError ? true : undefined}
          aria-describedby={commentError ? `${id}-count ${id}-error` : `${id}-count`}
          className="max-h-96"
        />
        <p
          id={`${id}-count`}
          className={cn('text-xs', tooLong ? 'text-destructive' : 'text-muted-foreground')}
        >
          {formatCount(length)} dari {formatCount(COMMENT_MAX)} karakter
        </p>
        {commentError && <FieldError id={`${id}-error`}>{commentError}</FieldError>}
      </Field>
      <FormError>
        {save.isError &&
          !errors.rating &&
          !errors.comment &&
          `Ulasan belum tersimpan. ${errorMessage(save.error)}`}
      </FormError>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="rounded-full" loading={save.isPending}>
          {isNew ? 'Kirim ulasan' : 'Simpan perubahan'}
        </Button>
        {!isNew && (
          <Button
            variant="secondary"
            className="rounded-full"
            disabled={save.isPending}
            onClick={onCancel}
          >
            Batal
          </Button>
        )}
      </div>
    </form>
  )
}
