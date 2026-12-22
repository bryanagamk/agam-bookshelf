import { LoaderCircle } from 'lucide-react'
import type { ComponentProps } from 'react'
import { buttonClass, type ButtonSize, type ButtonVariant } from './button-styles'

type ButtonProps = ComponentProps<'button'> & {
  variant?: ButtonVariant
  /** `loading` menonaktifkan klik tanpa menghilangkan fokus. */
  loading?: boolean
} & ({ size?: Exclude<ButtonSize, 'icon'> } | { size: 'icon'; 'aria-label': string })

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  type = 'button',
  className = '',
  onClick,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-busy={loading || undefined}
      aria-disabled={loading || rest['aria-disabled']}
      onClick={(event) => {
        // preventDefault juga mencegah submit ganda pada tombol type="submit".
        if (loading) event.preventDefault()
        else onClick?.(event)
      }}
      className={`${buttonClass(variant, size)} ${loading ? 'cursor-progress opacity-60' : ''} ${className}`}
    >
      {loading && <LoaderCircle aria-hidden className="size-4 motion-safe:animate-spin" />}
      {loading && size === 'icon' ? null : children}
    </button>
  )
}
