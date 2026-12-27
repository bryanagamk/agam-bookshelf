import { useId, type ReactNode, type RefObject } from 'react'
import { BottomSheet } from '@/components/BottomSheet'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useIsMobile } from '@/lib/use-media-query'

/** Pilihan tampilan dan filter: sheet bawah di ponsel, popover di layar lebar. */
export function OptionsSurface({
  title,
  open,
  onClose,
  trigger,
  startsWithField = false,
  children,
}: {
  title: string
  open: boolean
  onClose: () => void
  trigger: RefObject<HTMLButtonElement | null>
  /** Isinya diawali kolom ketik: di ponsel jangan langsung membuka keyboard di atas pilihannya. */
  startsWithField?: boolean
  children: ReactNode
}) {
  const mobile = useIsMobile()
  if (mobile) {
    return (
      <BottomSheet
        expandable
        open={open}
        onClose={onClose}
        title={title}
        onOpenAutoFocus={
          startsWithField
            ? (event) => {
                event.preventDefault()
                ;(event.currentTarget as HTMLElement).focus()
              }
            : undefined
        }
      >
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-6">
          {children}
        </div>
      </BottomSheet>
    )
  }
  return (
    <Popover open={open} onOpenChange={(next) => !next && onClose()}>
      <PopoverAnchor virtualRef={trigger as RefObject<HTMLButtonElement>} />
      <PopoverContent
        align="end"
        collisionPadding={16}
        aria-label={title}
        className="max-h-(--radix-popover-content-available-height) w-96 overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
        onInteractOutside={(event) => {
          // Tombolnya sendiri yang menutup; kalau tidak, klik yang sama membukanya lagi.
          if (trigger.current?.contains(event.target as Node)) event.preventDefault()
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** Satu pilihan dari beberapa, semuanya terlihat. */
export function Choices<T extends string>(props: {
  label: string
  options: { value: T; label: ReactNode }[]
  value: T
  onChange: (value: T) => void
}) {
  const id = useId()
  return (
    <div>
      <h3 id={id} className="mb-2.5 text-sm font-semibold">
        {props.label}
      </h3>
      <ToggleGroup
        type="single"
        spacing={2}
        aria-labelledby={id}
        className="w-full flex-wrap"
        value={props.value}
        onValueChange={(next) => next && props.onChange(next as T)}
      >
        {props.options.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="rounded-full bg-secondary px-4 data-[state=on]:bg-foreground data-[state=on]:text-background"
          >
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  )
}
