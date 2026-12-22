import type { LucideIcon } from 'lucide-react'
import { Slot } from 'radix-ui'
import type { ComponentProps, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useReaderPlace } from './reader-place'

interface ReaderActionProps extends Omit<ComponentProps<'button'>, 'children'> {
  icon: LucideIcon
  /** Name of the action; visible as text in the phone's dock, otherwise as a tooltip. */
  label: string
  /** Shorter text for the dock, where the label has little room. */
  shortLabel?: string
  /** Keyboard shortcut to mention in the tooltip. */
  shortcut?: string
  /** Renders the only child, such as a `<Link>`, instead of a button. */
  asChild?: boolean
  children?: ReactNode
}

/**
 * A control of the reader. It takes the shape of the place it is put in: a round button floating
 * over the page, an icon with text in the phone's dock, or a flat icon in the bar on wide screens.
 */
export function ReaderAction({
  icon: Icon,
  label,
  shortLabel = label,
  shortcut,
  asChild = false,
  className,
  children,
  ...props
}: ReaderActionProps) {
  const place = useReaderPlace()
  const inDock = place === 'dock'
  const button = (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      asChild={asChild}
      className={cn(
        'aria-expanded:bg-accent aria-pressed:text-primary aria-pressed:[&_svg]:fill-current',
        place === 'floating' && 'agam-float size-11 dense:size-11',
        inDock &&
          'h-13 w-18 flex-col gap-1 rounded-xl text-[0.6875rem] font-medium dense:h-13 dense:w-18',
        className,
      )}
      {...props}
    >
      {asChild && <Slot.Slottable>{children}</Slot.Slottable>}
      <Icon aria-hidden="true" className="size-5" />
      {inDock && <span className="leading-none">{shortLabel}</span>}
    </Button>
  )
  if (place !== 'bar') return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent sideOffset={6}>
        {label}
        {shortcut && <kbd className="ml-2 font-sans opacity-70">{shortcut}</kbd>}
      </TooltipContent>
    </Tooltip>
  )
}
