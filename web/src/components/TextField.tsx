import { useId, type ComponentProps, type ReactNode } from 'react'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

type TextFieldProps = ComponentProps<'input'> & {
  /** Wajib: placeholder bukan pengganti label. */
  label: string
  /** Sembunyikan label secara visual (tetap dibaca pembaca layar), mis. kolom pencarian. */
  hideLabel?: boolean
  hint?: ReactNode
  error?: string
}

/** Label + Input + petunjuk + error, dengan id dan atribut aria yang sudah tersambung. */
export function TextField({
  label,
  hideLabel = false,
  hint,
  error,
  id,
  className,
  ...rest
}: TextFieldProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const describedBy =
    [rest['aria-describedby'], hint && hintId, error && errorId].filter(Boolean).join(' ') ||
    undefined
  return (
    <Field className={className} data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={inputId} className={hideLabel ? 'sr-only' : undefined}>
        {label}
        {rest.required && !hideLabel && (
          <span aria-hidden className="-ml-1 text-destructive">
            *
          </span>
        )}
      </FieldLabel>
      <Input
        {...rest}
        id={inputId}
        aria-invalid={error ? true : rest['aria-invalid']}
        aria-describedby={describedBy}
      />
      {hint && <FieldDescription id={hintId}>{hint}</FieldDescription>}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  )
}
