import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { LoaderCircleIcon } from "lucide-react"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50 aria-busy:cursor-progress aria-busy:opacity-70 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary-hover",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive-hover",
        outline:
          "border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary-hover",
        ghost: "hover:bg-accent hover:text-accent-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // Target sentuh 44px; `dense:` = layar lebar dengan mouse (lihat index.css).
        default: "h-11 px-5 dense:h-9 dense:px-4",
        sm: "h-11 gap-1.5 px-4 dense:h-8 dense:px-3",
        lg: "h-12 px-6 text-base dense:h-11",
        icon: "size-11 dense:size-9",
        "icon-sm": "size-11 dense:size-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Menahan klik dan submit tanpa menghilangkan fokus (berbeda dari `disabled`). */
    loading?: boolean
  }

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  loading = false,
  type = "button",
  onClick,
  children,
  ...props
}: ButtonProps) {
  const shared = {
    "data-slot": "button",
    "data-variant": variant,
    "data-size": size,
    className: cn(buttonVariants({ variant, size, className })),
  }

  const spinner = (
    <LoaderCircleIcon aria-hidden className="motion-safe:animate-spin" />
  )
  const keepsLabel = !(loading && size?.startsWith("icon"))

  if (asChild) {
    const child = children as React.ReactElement<React.ComponentProps<"a">>
    return (
      <Slot.Root
        {...shared}
        aria-busy={loading || undefined}
        aria-disabled={loading || undefined}
        onClick={loading ? undefined : onClick}
        {...props}
      >
        {loading
          ? React.cloneElement(
              child,
              { onClick: (event) => event.preventDefault() },
              spinner,
              keepsLabel && child.props.children
            )
          : child}
      </Slot.Root>
    )
  }

  return (
    <button
      {...shared}
      type={type}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={(event) => {
        // preventDefault juga mencegah submit ganda pada type="submit".
        if (loading) event.preventDefault()
        else onClick?.(event)
      }}
      {...props}
    >
      {loading && spinner}
      {keepsLabel && children}
    </button>
  )
}

export { Button, buttonVariants }
