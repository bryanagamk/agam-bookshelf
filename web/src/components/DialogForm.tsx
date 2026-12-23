import { useEffect, useRef, type ReactNode, type SubmitEvent } from 'react'
import { FormError } from '@/components/FormError'
import { Button } from '@/components/ui/button'
import {
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

/** Isi `DialogContent` yang berupa formulir pendek. */
export function DialogForm({
  title,
  description,
  submitLabel,
  pending,
  errors,
  error,
  onSubmit,
  onClose,
  children,
}: {
  title: string
  description?: ReactNode
  submitLabel: string
  pending: boolean
  /** Objek baru setiap kali diperiksa; isian salah yang pertama difokuskan. */
  errors: Partial<Record<string, string>>
  /** Masalah yang bukan milik satu isian. */
  error?: string | false
  onSubmit: (data: FormData) => void
  onClose: () => void
  children: ReactNode
}) {
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    const [first] = Object.keys(errors)
    if (first) form.current?.querySelector<HTMLInputElement>(`[name=${first}]`)?.focus()
  }, [errors])

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pending) onSubmit(new FormData(event.currentTarget))
  }
  return (
    <form ref={form} noValidate onSubmit={submit} className="flex min-h-0 flex-col">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <DialogBody>
        {children}
        <FormError>{error ?? false}</FormError>
      </DialogBody>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          Batal
        </Button>
        <Button type="submit" loading={pending}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}
