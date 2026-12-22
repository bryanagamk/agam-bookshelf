import { useId, type ComponentProps, type ReactNode } from 'react'

type InputProps = Omit<ComponentProps<'input'>, 'size'> & {
  /** Wajib: placeholder bukan pengganti label. */
  label: string
  /** Sembunyikan label secara visual (tetap dibaca pembaca layar), mis. kolom pencarian. */
  hideLabel?: boolean
  hint?: ReactNode
  error?: string
}

export function Input({
  label,
  hideLabel = false,
  hint,
  error,
  id,
  className = '',
  ...rest
}: InputProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`
  const describedBy =
    [rest['aria-describedby'], hint && hintId, error && errorId].filter(Boolean).join(' ') ||
    undefined
  return (
    <div className={className}>
      <label
        htmlFor={inputId}
        className={hideLabel ? 'sr-only' : 'mb-1.5 block text-sm font-medium'}
      >
        {label}
        {rest.required && !hideLabel && (
          <span aria-hidden className="text-danger">
            {' '}
            *
          </span>
        )}
      </label>
      {/* 16px di layar kecil: di bawah itu iOS Safari memperbesar halaman saat fokus. */}
      <input
        {...rest}
        id={inputId}
        aria-invalid={error ? true : rest['aria-invalid']}
        aria-describedby={describedBy}
        className={`block min-h-11 w-full rounded-lg border bg-surface px-3 text-base text-ink placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-60 md:text-sm ${error ? 'border-danger' : 'border-control'}`}
      />
      {hint && (
        <p id={hintId} className="mt-1.5 text-sm text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
