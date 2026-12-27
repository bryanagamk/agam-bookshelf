import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Siapa yang boleh melihat bukunya. `only`: pilihan privatnya, dari sudut pandang yang memilih. */
export function AccessField({
  isPrivate,
  onChange,
  only = 'Hanya saya dan admin',
  disabled,
  className,
  children,
}: {
  isPrivate: boolean
  onChange: (isPrivate: boolean) => void
  only?: string
  disabled?: boolean
  className?: string
  /** Penjelasan di bawah pilihannya. */
  children?: ReactNode
}) {
  const id = useId()
  const options = [
    { value: false, name: 'Semua pembaca', text: 'Muncul di katalog semua orang yang punya akun.' },
    { value: true, name: only, text: 'Orang lain tidak bisa menemukan atau membukanya.' },
  ]
  return (
    <fieldset disabled={disabled} aria-describedby={`${id}-hint`} className={cn('min-w-0', className)}>
      <legend className="mb-2 text-sm font-medium">Siapa yang boleh melihat?</legend>
      <div className="grid gap-2 sm:grid-cols-2 sm:gap-3">
        {options.map(({ value, name, text }) => (
          <label
            key={name}
            className="flex cursor-pointer items-start gap-3 rounded-xl border bg-field px-4 py-3 has-checked:border-primary has-checked:bg-primary-soft has-disabled:cursor-default has-disabled:opacity-60"
          >
            <input
              type="radio"
              name={id}
              checked={isPrivate === value}
              onChange={() => onChange(value)}
              aria-describedby={`${id}-${value}`}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span className="min-w-0 text-sm">
              <span className="font-medium">{name}</span>
              <span id={`${id}-${value}`} className="block text-muted-foreground">
                {text}
              </span>
            </span>
          </label>
        ))}
      </div>
      <p id={`${id}-hint`} aria-live="polite" className="mt-2 text-sm text-muted-foreground empty:hidden">
        {children}
      </p>
    </fieldset>
  )
}
